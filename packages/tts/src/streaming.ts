/**
 * PcmStreamEngine — real-time TTS playback over WebSocket + Web Audio API.
 *
 * Protocol (see tts-service/app/main.py):
 *   client → {"type":"start","id":"j1","text":"...","provider":"edge","voice":"...",
 *             "rate":1,"pitch":1,"volume":1,"format":"pcm"}
 *   client → {"type":"cancel","id":"j1"}
 *   server → {"type":"start","id":"j1","format":"pcm","sampleRate":24000,"channels":1,"encoding":"s16le"}
 *   server → <binary PCM s16le mono 24kHz chunks>
 *   server → {"type":"end","id":"j1","bytes":123,"durationMs":456}
 *
 * Audio chunks are converted to Float32 AudioBuffers and scheduled
 * sequentially on an AudioContext timeline, so playback starts as soon as
 * the first ~40ms frame arrives and continues gaplessly while the rest of
 * the paragraph (and prefetched next paragraphs) stream in.
 */

export interface PcmStreamConfig {
  provider: string;
  voiceId: string;
  pitch?: number;
  volume?: number;
  rate: number;
}

export interface PcmStreamCallbacks {
  onStart?: () => void;
  onParagraphChange?: (paragraphIndex: number, text: string) => void;
  onProgress?: (info: {
    paragraphIndex: number;
    paragraphProgress: number;
    paragraphElapsedSec: number;
    paragraphDurationSec: number | null;
    isPlaying: boolean;
  }) => void;
  onEnd?: () => void;
  onError?: (err: Error) => void;
}

export interface PcmStreamPlayOptions {
  wsUrl: string;
  paragraphs: string[];
  startIndex: number;
  startOffsetSec: number;
  config: PcmStreamConfig;
  callbacks: PcmStreamCallbacks;
}

interface StreamJob {
  id: string;
  paragraphIndex: number;
  text: string;
  rate: number;
  offsetSec: number;
  skipSamples: number;
  carryByte: number | null;
  started: boolean;
  /** ctx.currentTime when the audible part of this paragraph starts. */
  timelineStart: number | null;
  /** ctx.currentTime where all currently scheduled audio ends. */
  scheduledEnd: number;
  bufferedAudibleSec: number;
  /** 断流顺延时间线时记录的已播位置下限（源音频秒），保证进度/偏移单调不回退。 */
  playedFloorSec: number;
  /** Full paragraph duration in seconds once `end` received. */
  totalDurationSec: number | null;
  ended: boolean;
  /** Whether binary frames should be attributed to this job. */
  accepting: boolean;
  sources: AudioBufferSourceNode[];
}

type EngineState = 'idle' | 'loading' | 'playing' | 'paused';

const SAMPLE_RATE = 24000;
const SAMPLE_RATE_FALLBACK = 24000;
const PREROLL_SEC = 0.06;
const TIMER_MS = 80;

function estimateDurationSec(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // CJK / full-width punctuation counts as 1, latin/digits as ~0.3
    if (code >= 0x2e80) units += 1;
    else units += 0.3;
  }
  return Math.max(0.4, units / 4.4);
}

function int16ToFloat32(bytes: Uint8Array, sampleOffset: number, sampleCount: number): Float32Array {
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteStart = sampleOffset * 2;
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(byteStart + i * 2, true) / 32768;
  }
  return out;
}

export class PcmStreamEngine {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private ws: WebSocket | null = null;
  private wsUrl = '';
  private state: EngineState = 'idle';

  private paragraphs: string[] = [];
  private jobs = new Map<string, StreamJob>();
  private wireJob: StreamJob | null = null;
  private activeJob: StreamJob | null = null;
  private latestJob: StreamJob | null = null;
  private nextTimelineTime = 0;
  private nextJobSeq = 0;
  private currentParagraphIndex = 0;
  private callbacks: PcmStreamCallbacks = {};
  private config: PcmStreamConfig = { provider: 'edge', voiceId: '', rate: 1 };
  private timer: ReturnType<typeof setInterval> | null = null;
  private volume = 1;
  private startedEmitted = false;
  private sealed = false;
  private streamExhausted = false;

  getState(): EngineState {
    return this.state;
  }

  getCurrentParagraphIndex(): number {
    return this.currentParagraphIndex;
  }

  /** Elapsed audio seconds within the current paragraph (includes resume offset). */
  getCurrentOffsetSec(): number {
    const job = this.activeJob;
    if (!job || job.timelineStart === null || !this.ctx) {
      return job ? job.offsetSec : 0;
    }
    return this.playedSec(job, this.ctx.currentTime);
  }

  /**
   * 该段落当前实际可播的音频位置（源音频秒，含续播偏移）。
   * 只累计已调度到时间线的区间 [timelineStart, scheduledEnd]，且不低于断流前
   * 已播到的位置：断流（underrun）时进度冻结而不是超前，恢复后不回跳。
   */
  private playedSec(job: StreamJob, now: number): number {
    if (job.timelineStart === null) return job.offsetSec;
    const audibleSpan = Math.max(0, job.scheduledEnd - job.timelineStart);
    const delta = Math.max(0, Math.min(now - job.timelineStart, audibleSpan));
    let val = job.offsetSec + delta * job.rate;
    if (val < job.playedFloorSec) val = job.playedFloorSec;
    if (job.totalDurationSec !== null) val = Math.min(job.totalDurationSec, val);
    return val;
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.gain && this.ctx) {
      try {
        this.gain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
      } catch {
        this.gain.gain.value = this.volume;
      }
    }
  }

  private ensureContext(): AudioContext {
    if (this.ctx) return this.ctx;
    const Ctor: typeof AudioContext =
      (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) {
      throw new Error('当前环境不支持 Web Audio API，无法播放实时语音');
    }
    const ctx = new Ctor({ sampleRate: SAMPLE_RATE } as AudioContextOptions);
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    gain.connect(ctx.destination);
    this.ctx = ctx;
    this.gain = gain;
    return ctx;
  }

  async play(opts: PcmStreamPlayOptions): Promise<void> {
    this.teardownConnection();
    this.stopAllSources();
    this.jobs.clear();
    this.wireJob = null;
    this.activeJob = null;
    this.latestJob = null;
    this.nextTimelineTime = 0;
    this.startedEmitted = false;
    this.sealed = false;
    this.streamExhausted = false;

    this.paragraphs = opts.paragraphs;
    this.config = { ...opts.config };
    this.volume = opts.config.volume ?? 1;
    this.callbacks = opts.callbacks;
    this.wsUrl = opts.wsUrl;
    this.currentParagraphIndex = opts.startIndex;

    let ctx: AudioContext;
    try {
      ctx = this.ensureContext();
      this.volume = opts.config.volume ?? 1;
      this.gain!.gain.value = this.volume;
    } catch (err) {
      this.fail(err as Error);
      return;
    }
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        /* resume may need a user gesture; play() is normally called from one */
      }
    }

    this.state = 'loading';
    this.startTimer();
    this.connectSocket();
    this.startParagraph(opts.startIndex, Math.max(0, opts.startOffsetSec));
  }

  private connectSocket(): void {
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl);
    } catch (err) {
      this.fail(new Error(`无法连接实时语音服务: ${(err as Error).message}`));
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data === 'string') {
        this.handleTextMessage(ev.data);
      } else if (ev.data instanceof ArrayBuffer) {
        this.handleBinary(ev.data);
      } else if (ev.data && typeof (ev.data as Blob).arrayBuffer === 'function') {
        (ev.data as Blob).arrayBuffer().then((buf) => {
          if (this.ws === ws) this.handleBinary(buf);
        }).catch(() => {});
      }
    };
    ws.onerror = () => {
      if (this.ws !== ws) return;
      if (this.state !== 'idle') {
        this.fail(new Error('实时语音连接错误'));
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      if (this.state !== 'idle' && !this.sealed) {
        this.fail(new Error(`实时语音连接已断开 (${ev.code || 'closed'})`));
      }
    };
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private startParagraph(index: number, offsetSec: number): void {
    if (this.sealed) return;
    if (index >= this.paragraphs.length) {
      this.streamExhausted = true;
      // No paragraph has ever been scheduled (e.g. start index beyond end).
      if (!this.latestJob) this.finish();
      return;
    }
    const text = (this.paragraphs[index] || '').trim();
    if (!text) {
      // skip empty paragraph
      this.startParagraph(index + 1, 0);
      return;
    }
    const id = `j${++this.nextJobSeq}`;
    const job: StreamJob = {
      id,
      paragraphIndex: index,
      text,
      rate: Math.max(0.25, Math.min(4, this.config.rate || 1)),
      offsetSec,
      skipSamples: Math.round(offsetSec * SAMPLE_RATE),
      carryByte: null,
      started: false,
      timelineStart: null,
      scheduledEnd: 0,
      bufferedAudibleSec: 0,
      playedFloorSec: 0,
      totalDurationSec: null,
      ended: false,
      accepting: true,
      sources: [],
    };
    this.jobs.set(id, job);
    this.latestJob = job;
    if (!this.activeJob || index <= this.activeJob.paragraphIndex) {
      this.activeJob = job;
      if (index === this.currentParagraphIndex || index < this.currentParagraphIndex) {
        this.currentParagraphIndex = index;
      }
    }

    const msg = {
      type: 'start',
      id,
      text,
      provider: this.config.provider || 'edge',
      voice: this.config.voiceId || '',
      rate: 1,
      pitch: this.config.pitch ?? 1,
      volume: 1,
      format: 'pcm',
    };
    // If the socket is still connecting, send once open.
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.CONNECTING) {
      ws.addEventListener('open', () => {
        if (this.ws === ws) this.sendJson(msg);
      }, { once: true });
    } else if (!this.sendJson(msg)) {
      this.fail(new Error('实时语音连接未就绪'));
    }
  }

  private handleTextMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const id = typeof msg.id === 'string' ? msg.id : '';
    if (msg.type === 'start') {
      const job = this.jobs.get(id);
      if (job) {
        this.wireJob = job;
        job.accepting = true;
      }
      return;
    }
    if (msg.type === 'segment') {
      // Not used in pcm mode; binary frames still follow wireJob.
      return;
    }
    if (msg.type === 'end') {
      const job = this.jobs.get(id);
      if (!job) return;
      job.ended = true;
      job.accepting = false;
      if (typeof msg.bytes === 'number' && msg.bytes > 0) {
        job.totalDurationSec = msg.bytes / (SAMPLE_RATE * 2);
      }
      if (this.activeJob?.id === job.id) {
        this.emitProgress();
      }
      // Prefetch the next non-empty paragraph immediately so its audio is
      // scheduled right after the current timeline — gapless across paragraphs.
      let nextIndex = job.paragraphIndex + 1;
      while (nextIndex < this.paragraphs.length && !(this.paragraphs[nextIndex] || '').trim()) {
        nextIndex++;
      }
      if (!this.sealed && nextIndex < this.paragraphs.length) {
        const already = Array.from(this.jobs.values()).some(
          (j) => j.paragraphIndex === nextIndex,
        );
        if (!already) this.startParagraph(nextIndex, 0);
      } else {
        this.streamExhausted = true;
      }
      // Resume offset exceeded the whole final paragraph: nothing scheduled.
      if (this.streamExhausted && job.timelineStart === null) {
        this.finish();
      }
      return;
    }
    if (msg.type === 'cancelled') {
      const job = this.jobs.get(id);
      if (job) {
        job.accepting = false;
        job.ended = true;
      }
      return;
    }
    if (msg.type === 'error') {
      this.fail(new Error(msg.message || '实时语音合成失败'));
      return;
    }
  }

  private handleBinary(data: ArrayBuffer): void {
    const job = this.wireJob;
    const ctx = this.ctx;
    const gain = this.gain;
    if (!job || !job.accepting || !ctx || !gain || this.sealed) return;

    let bytes = new Uint8Array(data);
    if (job.carryByte !== null && bytes.length > 0) {
      const merged = new Uint8Array(bytes.length + 1);
      merged[0] = job.carryByte;
      merged.set(bytes, 1);
      bytes = merged;
      job.carryByte = null;
    }
    if (bytes.length % 2 === 1) {
      job.carryByte = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    const totalSamples = bytes.length / 2;
    if (totalSamples <= 0) return;

    let startSample = 0;
    if (job.skipSamples > 0) {
      const skip = Math.min(job.skipSamples, totalSamples);
      job.skipSamples -= skip;
      startSample = skip;
    }
    const sampleCount = totalSamples - startSample;
    if (sampleCount <= 0) return;

    try {
      const floats = int16ToFloat32(bytes, startSample, sampleCount);
      const buffer = ctx.createBuffer(1, sampleCount, SAMPLE_RATE);
      buffer.getChannelData(0).set(floats);

      const now = ctx.currentTime;
      if (job.timelineStart === null) {
        // First audible chunk of this job.
        const base = this.nextTimelineTime > now + 0.01
          ? this.nextTimelineTime
          : now + PREROLL_SEC;
        job.timelineStart = base;
        job.scheduledEnd = base;
        this.nextTimelineTime = base;
      } else if (job.scheduledEnd < now + 0.01) {
        // Underrun: synthesis/network fell behind playback. Shift this job's
        // timeline forward by the gap so progress stays consistent.
        const playedSoFar = job.offsetSec + (job.scheduledEnd - job.timelineStart) * job.rate;
        if (playedSoFar > job.playedFloorSec) job.playedFloorSec = playedSoFar;
        const gap = now + 0.02 - job.scheduledEnd;
        job.timelineStart += gap;
        job.scheduledEnd += gap;
        this.nextTimelineTime = job.scheduledEnd;
      }

      const startAt = Math.max(this.nextTimelineTime, now + 0.005);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = job.rate;
      src.connect(gain);
      src.start(startAt);
      src.onended = () => {
        const idx = job.sources.indexOf(src);
        if (idx >= 0) job.sources.splice(idx, 1);
        try {
          src.disconnect();
        } catch {
          /* ignore */
        }
      };
      job.sources.push(src);
      this.nextTimelineTime = startAt + buffer.duration / job.rate;
      job.scheduledEnd = this.nextTimelineTime;
      job.bufferedAudibleSec += buffer.duration;
      job.started = true;

      if (!this.startedEmitted) {
        this.startedEmitted = true;
        this.state = 'playing';
        this.callbacks.onStart?.();
      }
    } catch (err) {
      this.fail(err as Error);
    }
  }

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TIMER_MS);
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const ctx = this.ctx;
    if (!ctx || this.sealed) return;
    if (this.state !== 'playing') return; // paused or loading
    const now = ctx.currentTime;

    // Pick the job whose timeline is currently playing (latest started job
    // with timelineStart <= now).
    let current = this.activeJob;
    let found: StreamJob | null = null;
    for (const job of this.jobs.values()) {
      if (job.timelineStart === null) continue;
      if (job.timelineStart <= now) {
        if (!found || job.timelineStart >= (found.timelineStart ?? 0)) {
          found = job;
        }
      }
    }
    if (found && found !== this.activeJob) {
      current = found;
      this.activeJob = found;
      if (found.paragraphIndex !== this.currentParagraphIndex) {
        this.currentParagraphIndex = found.paragraphIndex;
        this.callbacks.onParagraphChange?.(found.paragraphIndex, found.text);
      }
    }
    if (!current) {
      // No audio scheduled yet.
      return;
    }

    // Completion check: no more paragraphs will be scheduled, the final job
    // has ended on the wire, and its scheduled audio has fully played out.
    const lastJob = this.latestJob;
    if (
      this.streamExhausted &&
      lastJob &&
      lastJob.ended &&
      lastJob.timelineStart !== null &&
      now >= lastJob.scheduledEnd
    ) {
      this.finish();
      return;
    }

    this.emitProgressFor(current, now);
  }

  private emitProgress(): void {
    const ctx = this.ctx;
    if (!ctx || !this.activeJob) return;
    this.emitProgressFor(this.activeJob, ctx.currentTime);
  }

  private emitProgressFor(job: StreamJob, now: number): void {
    const elapsed = this.playedSec(job, now);
    // 注意：估算总长不能把 elapsed 算进来——断流且 end 未到时 elapsed 会冻结
    // 在已缓冲位置，若用 elapsed 当总长会让进度显示 100%。
    const guessTotal = Math.max(
      estimateDurationSec(job.text),
      job.offsetSec + job.bufferedAudibleSec,
    );
    const total = job.totalDurationSec ?? guessTotal;
    const progress = total > 0 ? Math.max(0, Math.min(1, elapsed / total)) : 0;
    this.callbacks.onProgress?.({
      paragraphIndex: job.paragraphIndex,
      paragraphProgress: progress,
      paragraphElapsedSec: Math.min(elapsed, total),
      paragraphDurationSec: job.totalDurationSec,
      isPlaying: this.state === 'playing',
    });
  }

  async pause(): Promise<void> {
    if (this.state !== 'playing' || !this.ctx) return;
    try {
      await this.ctx.suspend();
    } catch {
      /* ignore */
    }
    this.state = 'paused';
  }

  async resume(): Promise<void> {
    if (this.state !== 'paused' || !this.ctx) return;
    try {
      await this.ctx.resume();
    } catch {
      /* ignore */
    }
    this.state = 'playing';
  }

  stop(): void {
    this.sealed = true;
    this.stopTimer();
    this.teardownConnection(true);
    this.stopAllSources();
    this.jobs.clear();
    this.wireJob = null;
    this.activeJob = null;
    this.latestJob = null;
    this.nextTimelineTime = 0;
    this.startedEmitted = false;
    this.state = 'idle';
  }

  private finish(): void {
    if (this.sealed) return;
    this.sealed = true;
    this.stopTimer();
    this.state = 'idle';
    // Let already scheduled tail audio finish playing, but release socket.
    this.closeSocket();
    this.callbacks.onEnd?.();
  }

  private fail(err: Error): void {
    if (this.sealed) return;
    this.sealed = true;
    this.stopTimer();
    this.teardownConnection(true);
    this.stopAllSources();
    this.jobs.clear();
    this.wireJob = null;
    this.activeJob = null;
    this.latestJob = null;
    this.state = 'idle';
    this.callbacks.onError?.(err);
  }

  private teardownConnection(sendCancel = false): void {
    const job = this.wireJob;
    if (sendCancel && job && this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: 'cancel', id: job.id }));
      } catch {
        /* ignore */
      }
    }
    this.closeSocket();
  }

  private closeSocket(): void {
    const ws = this.ws;
    this.ws = null;
    this.wireJob = null;
    if (ws) {
      try {
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        /* ignore */
      }
    }
  }

  private stopAllSources(): void {
    for (const job of this.jobs.values()) {
      for (const src of job.sources) {
        try {
          src.stop();
        } catch {
          /* ignore */
        }
        try {
          src.disconnect();
        } catch {
          /* ignore */
        }
      }
      job.sources = [];
    }
  }
}
