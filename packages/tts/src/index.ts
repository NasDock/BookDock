/**
 * @bookdock/tts — paragraph-level TTS manager for the desktop app.
 *
 * Replaces the previous single-blob ServerTTS implementation. This version
 * operates on a list of paragraphs (not free text) and exposes
 * paragraph-aware seek + progress callbacks.
 *
 * Key behaviour:
 *   - On `play()`, fetches audio URL for paragraph[i], plays it.
 *   - On `ended`, automatically advances to i+1 (after prefetching it).
 *   - Prefetches the next paragraph's audio while the current one plays.
 *   - Persists progress to the server (debounced).
 *   - `seek(globalProgress)` finds the paragraph + audio offset for any
 *     0..1 position and jumps there.
 */
import { getApiClient } from '@bookdock/api-client';
import { PcmStreamEngine } from './streaming.ts';
import type {
    BookLastReadPayload,
    Paragraph,
    SynthesizeParagraphRequest,
    TtsProgressPayload,
    TTSProvider,
    TTSVoice,
} from '@bookdock/api-client';

export type { Paragraph, TTSProvider, TTSVoice } from '@bookdock/api-client';

/** 默认朗读音色：大陆国语·云扬（Edge TTS ShortName = zh-CN-YunyangNeural） */
export const DEFAULT_TTS_VOICE_ID = 'zh-CN-YunyangNeural';

/** 无已选音色时的默认选择：优先云扬，其次任意中文音色，最后退回列表首项。
 *  与鸿蒙端 TTSScreen.preferredVoiceId() 保持一致。 */
export function pickDefaultVoiceId(voices: TTSVoice[]): string {
  if (voices.length === 0) return DEFAULT_TTS_VOICE_ID;
  const yunyang = voices.find((v) => v.id === DEFAULT_TTS_VOICE_ID);
  if (yunyang) return yunyang.id;
  const chinese = voices.find((v) =>
    (v.language || v.lang || '').toLowerCase().startsWith('zh'),
  );
  return chinese ? chinese.id : voices[0].id;
}

export const PREVIEW_TEXT = '你好，这是一段语音试听，欢迎使用书仓听书。';

/** 试听指定音色（走新的 /tts/synthesize 接口，不落 bookId，不影响阅读进度）。
 *  返回 stop 函数，便于连续点击时中断上一段试听。 */
export async function speakPreview(opts: {
  provider?: string;
  voiceId?: string;
  rate?: number;
  volume?: number;
  text?: string;
  onEnd?: () => void;
}): Promise<() => void> {
  const api = getApiClient();
  const r = await api.synthesizeParagraph({
    text: opts.text || PREVIEW_TEXT,
    provider: opts.provider || 'edge',
    voice: opts.voiceId || DEFAULT_TTS_VOICE_ID,
    rate: opts.rate ?? 1.0,
    volume: opts.volume ?? 1.0,
  });
  if (!r.success || !r.data) throw new Error(r.error || '试听合成失败');

  const url = r.data.url.startsWith('http')
    ? r.data.url
    : `${api.serverBaseURL}${r.data.url}`;
  const audio = new Audio(url);
  audio.playbackRate = opts.rate ?? 1.0;
  audio.volume = opts.volume ?? 1.0;
  const stop = () => {
    audio.pause();
    audio.currentTime = 0;
  };
  audio.onended = () => {
    stop();
    opts.onEnd?.();
  };
  audio.onerror = () => opts.onEnd?.();
  await audio.play();
  return stop;
}

export interface TTSConfig {
  provider?: string;
  voiceId?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  /** Set by callers so progress is persisted against this book */
  bookId?: string;
  chapterIndex?: number;
}

/** Per-call overrides (used by the reader page to switch voice/provider
 *  without mutating the global config). Empty / undefined fields fall
 *  back to `cfg`. */
export type TTSOverrides = Partial<Pick<TTSConfig, 'provider' | 'voiceId' | 'rate' | 'pitch' | 'volume'>>;

export interface TTSProgress {
  paragraphIndex: number;
  totalParagraphs: number;
  /** 0..1, within the current paragraph audio */
  paragraphProgress: number;
  /** 0..1, across the whole chapter */
  chapterProgress: number;
  currentText: string;
  isPlaying: boolean;
}

export type TTSState = 'idle' | 'playing' | 'paused' | 'loading' | 'error';

/** Identifies what is currently being listened to. Used by the global
 *  mini player to label playback and to deep-link back to the detail page. */
export interface TTSPlaybackContext {
  bookId?: string;
  bookTitle?: string;
  /** 封面地址（相对路径或绝对 URL，由展示端按需拼服务端地址） */
  coverUrl?: string;
  chapterIndex?: number;
  chapterTitle?: string;
}

/** Immutable-enough snapshot consumed by global listeners (mini player). */
export interface TTSManagerSnapshot {
  state: TTSState;
  progress: TTSProgress;
  context: TTSPlaybackContext;
  /** True while there is a chapter loaded and playback is active/pending. */
  isActive: boolean;
}

export interface TTSEventCallbacks {
  onStart?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onEnd?: () => void;
  onProgress?: (p: TTSProgress) => void;
  onParagraphChange?: (paragraphIndex: number, paragraph: Paragraph) => void;
  onError?: (err: Error) => void;
}

export class TTSManager {
  // 始终取当前全局 ApiClient：initApiClient() 会替换实例（登录、切换服务器地址），
  // 不能在构造时缓存，否则长生命周期的 TTS 单例会一直请求旧地址（如 localhost）。
  private get api() {
    return getApiClient();
  }
  private cfg: TTSConfig = {};

  private paragraphs: Paragraph[] = [];
  private currentIndex = 0;
  private engine = new PcmStreamEngine();
  private state: TTSState = 'idle';
  private cb: TTSEventCallbacks = {};
  private progress: TTSProgress = {
    paragraphIndex: 0,
    totalParagraphs: 0,
    paragraphProgress: 0,
    chapterProgress: 0,
    currentText: '',
    isPlaying: false,
  };
  private voices: TTSVoice[] = [];
  private lastSaveAt = 0;
  /** Tracks the provider the voices list was loaded for, so we can
   *  refetch when the user switches provider. */
  private voicesProvider: string | null = null;
  private providers: TTSProvider[] = [];
  private providersLoaded = false;
  /** Per-call overrides set by the most recent play() call. */
  private activeOverrides: TTSOverrides | null = null;
  /** Last payload that was actually written to the server. Lets callers
   *  (e.g. Reader-TTS) read back the most recent server-side state
   *  for resume UI. */
  private lastSavedProgress: TtsProgressPayload | null = null;
  /** What is being played — survives page unmount so the global mini
   *  player can show it and navigate back to the right book. */
  private context: TTSPlaybackContext = {};
  private listeners = new Set<(snapshot: TTSManagerSnapshot) => void>();

  async initialize(provider = 'edge'): Promise<void> {
    await this.loadProviders();
    await this.loadVoices(provider);
  }

  async loadProviders(): Promise<TTSProvider[]> {
    if (this.providersLoaded) return this.providers;
    try {
      const r = await this.api.getTtsProviders();
      const list = (r.success && r.data?.providers) ? r.data.providers : [];
      this.providers = list;
      this.providersLoaded = true;
    } catch {
      this.providers = [];
    }
    return this.providers;
  }

  getProviders(): TTSProvider[] { return this.providers; }

  /** Fetch the voice list for a given provider. Re-fetches if the
   *  provider differs from the last loaded one. */
  async loadVoices(provider = 'edge', language?: string): Promise<TTSVoice[]> {
    try {
      const r = await this.api.getVoices(provider, language);
      if (r.success && r.data) {
        this.voices = r.data;
        this.voicesProvider = provider;
      } else {
        this.voices = [];
        this.voicesProvider = provider;
      }
    } catch {
      this.voices = [];
    }
    return this.voices;
  }

  /** Returns the provider that the cached voices list belongs to. */
  getVoicesProvider(): string | null { return this.voicesProvider; }

  getAvailableVoices(): TTSVoice[] { return this.voices; }
  getState(): TTSState { return this.state; }
  getProgress(): TTSProgress { return this.progress; }
  getParagraphs(): Paragraph[] { return this.paragraphs; }
  getContext(): TTSPlaybackContext { return { ...this.context }; }

  /** Rebind UI callbacks when a page remounts over an ongoing playback,
   *  without restarting it. */
  setCallbacks(cb: TTSEventCallbacks) { this.cb = cb; }

  setPlaybackContext(ctx: TTSPlaybackContext) {
    this.context = { ...this.context, ...ctx };
    this._emit();
  }

  getSnapshot(): TTSManagerSnapshot {
    return {
      state: this.state,
      progress: { ...this.progress },
      context: {
        bookId: this.cfg.bookId,
        chapterIndex: this.cfg.chapterIndex,
        ...this.context,
      },
      isActive: this.paragraphs.length > 0 &&
        (this.state === 'playing' || this.state === 'paused' || this.state === 'loading'),
    };
  }

  /** Subscribe to global playback state. Immediately emits the current
   *  snapshot, and returns an unsubscribe function. */
  subscribe(listener: (snapshot: TTSManagerSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => { this.listeners.delete(listener); };
  }

  private _emit() {
    const snapshot = this.getSnapshot();
    this.listeners.forEach((listener) => listener(snapshot));
  }

  setConfig(cfg: TTSConfig) {
    this.cfg = { ...this.cfg, ...cfg };
  }
  setProvider(p: string) {
    if (this.cfg.provider === p) return;
    this.cfg.provider = p;
    if (this.activeOverrides) this.activeOverrides = { ...this.activeOverrides, provider: p };
    if (this._isActivePlayback()) void this._restartAtCurrent();
  }
  setVoice(voiceId: string) {
    if (this.cfg.voiceId === voiceId) return;
    this.cfg.voiceId = voiceId;
    if (this.activeOverrides) this.activeOverrides = { ...this.activeOverrides, voiceId };
    if (this._isActivePlayback()) void this._restartAtCurrent();
  }

  /** Read the live configuration (bookId / provider / voice / rate /
   *  volume). Useful for callers that need the most recent values
   *  without waiting for the React effect to flush stale state
   *  into the manager. */
  getConfig(): TTSConfig { return { ...this.cfg }; }
  getCurrentOffsetMs(): number {
    return Math.round(this.engine.getCurrentOffsetSec() * 1000);
  }
  setRate(rate: number) {
    const clamped = Math.max(0.25, Math.min(4, rate));
    if (this.cfg.rate === clamped) return;
    this.cfg.rate = clamped;
    if (this.activeOverrides) this.activeOverrides = { ...this.activeOverrides, rate: clamped };
    if (this.state === 'playing' || this.state === 'loading') {
      void this._restartAtCurrent();
    }
  }
  setVolume(volume: number) {
    const clamped = Math.max(0, Math.min(1, volume));
    this.cfg.volume = clamped;
    if (this.activeOverrides) this.activeOverrides = { ...this.activeOverrides, volume: clamped };
    this.engine.setVolume(clamped);
  }
  setPlaybackRate(rate: number) { this.setRate(rate); }

  private _isActivePlayback(): boolean {
    return this.state === 'playing' || this.state === 'loading';
  }

  private _wsUrl(): string {
    const base = this.api.serverBaseURL.replace(/\/+$/, '').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const token = this.api.getToken?.() || '';
    return `${base}/ws/tts?token=${encodeURIComponent(token)}`;
  }

  private _engineCallbacks(): {
    onStart: () => void;
    onParagraphChange: (idx: number, text: string) => void;
    onProgress: (info: any) => void;
    onEnd: () => void;
    onError: (err: Error) => void;
  } {
    return {
      onStart: () => {
        this.state = 'playing';
        this.progress.isPlaying = true;
        this.cb.onStart?.();
        this._emit();
      },
      onParagraphChange: (idx: number, text: string) => {
        this.currentIndex = idx;
        this.progress.paragraphIndex = idx;
        this.progress.currentText = text;
        this.cb.onParagraphChange?.(idx, this.paragraphs[idx]);
        this._emit();
      },
      onProgress: (info) => {
        this.currentIndex = info.paragraphIndex;
        this.progress.paragraphIndex = info.paragraphIndex;
        this.progress.paragraphProgress = info.paragraphProgress;
        this.progress.chapterProgress =
          (info.paragraphIndex + info.paragraphProgress) / Math.max(1, this.paragraphs.length);
        this.progress.currentText = this.paragraphs[info.paragraphIndex]?.text || '';
        this.progress.isPlaying = this.state === 'playing';
        this.cb.onProgress?.(this.progress);
        this._emit();
        const now = Date.now();
        if (now - this.lastSaveAt > 5000) {
          this.lastSaveAt = now;
          void this.persistProgress();
        }
      },
      onEnd: () => {
        this.state = 'idle';
        this.progress.isPlaying = false;
        this.progress.paragraphProgress = 1;
        this.progress.chapterProgress = 1;
        this.cb.onEnd?.();
        this._emit();
        void this.persistProgress(true);
      },
      onError: (err: Error) => {
        this.state = 'error';
        this.progress.isPlaying = false;
        this.cb.onError?.(err);
        this._emit();
      },
    };
  }

  private async _startEngine(startIndex: number, startOffsetSec: number): Promise<void> {
    const eff = this._effective();
    this.progress.paragraphIndex = startIndex;
    this.progress.paragraphProgress = 0;
    this.progress.currentText = this.paragraphs[startIndex]?.text || '';
    this.currentIndex = startIndex;
    this.state = 'loading';
    this.progress.isPlaying = false;
    this.cb.onParagraphChange?.(startIndex, this.paragraphs[startIndex]);
    this._emit();
    await this.engine.play({
      wsUrl: this._wsUrl(),
      paragraphs: this.paragraphs.map((p) => p.text),
      startIndex,
      startOffsetSec,
      config: {
        provider: eff.provider || 'edge',
        voiceId: eff.voiceId || '',
        pitch: eff.pitch,
        volume: eff.volume ?? 1,
        rate: eff.rate ?? 1,
      },
      callbacks: this._engineCallbacks(),
    });
  }

  private async _restartAtCurrent(): Promise<void> {
    if (!this.paragraphs.length) return;
    const idx = Math.max(0, Math.min(this.engine.getCurrentParagraphIndex(), this.paragraphs.length - 1));
    const offsetSec = this.engine.getCurrentOffsetSec();
    await this._startEngine(idx, offsetSec);
  }

  async play(
    paragraphs: Paragraph[],
    startIndex = 0,
    callbacks: TTSEventCallbacks = {},
    overrides?: TTSOverrides,
    startOffsetMs = 0,
  ): Promise<void> {
    if (!paragraphs.some((p) => (p.text || '').trim().length > 0)) {
      callbacks.onError?.(new Error('No paragraphs to play'));
      return;
    }
    // 保留原始段落数组与索引（空段落由引擎跳过），避免进度索引与章节不一致。
    this.paragraphs = paragraphs;
    this.progress.totalParagraphs = paragraphs.length;
    this.cb = callbacks;
    this.currentIndex = Math.max(0, Math.min(startIndex, paragraphs.length - 1));
    this.activeOverrides = overrides || null;
    await this._startEngine(this.currentIndex, Math.max(0, startOffsetMs) / 1000);
  }

  async resume(): Promise<void> {
    if (this.state === 'paused') {
      await this.engine.resume();
      this.state = 'playing';
      this.progress.isPlaying = true;
      this.cb.onResume?.();
      this._emit();
    }
  }

  async pause(): Promise<void> {
    if (this.state === 'playing') {
      await this.engine.pause();
      this.state = 'paused';
      this.progress.isPlaying = false;
      this.cb.onPause?.();
      this._emit();
      await this.persistProgress();
    }
  }

  async stop(): Promise<void> {
    this.engine.stop();
    this.state = 'idle';
    this.progress.isPlaying = false;
    this.activeOverrides = null;
    this._emit();
    await this.persistProgress(true);
  }

  async seek(globalProgress: number): Promise<void> {
    if (!this.paragraphs.length) return;
    const clamped = Math.max(0, Math.min(1, globalProgress));
    const targetParaIdx = Math.floor(clamped * this.paragraphs.length);
    const fracInPara = clamped * this.paragraphs.length - targetParaIdx;
    await this.jumpTo(targetParaIdx, fracInPara);
  }

  async jumpTo(paragraphIndex: number, fracInParagraph = 0): Promise<void> {
    if (!this.paragraphs.length) return;
    const idx = Math.max(0, Math.min(paragraphIndex, this.paragraphs.length - 1));
    const para = this.paragraphs[idx];
    // Estimate the target offset inside the paragraph from its character count.
    const estSec = Math.max(0.4, (para.text || '').length / 4.2);
    await this._startEngine(idx, Math.max(0, Math.min(1, fracInParagraph)) * estSec);
  }

  /** Merge `cfg` with `activeOverrides` (overrides win). */
  private _effective(): TTSConfig {
    return { ...this.cfg, ...(this.activeOverrides || {}) };
  }

  private async persistProgress(force = false): Promise<void> {
    if (!this.cfg.bookId) return;
    const payload: TtsProgressPayload = {
      bookId: this.cfg.bookId,
      chapterIndex: this.cfg.chapterIndex ?? 0,
      paragraphIndex: this.currentIndex,
      audioOffsetMs: this.getCurrentOffsetMs(),
      voice: this.cfg.voiceId,
      provider: this.cfg.provider,
      totalParagraphs: this.paragraphs.length,
    };
    this.lastSavedProgress = payload;
    // Mirror the latest position into the global "last listened" pointer
    // so the book detail page's "继续听书" button can deep-link straight
    // back here across devices.
    const lastRead: BookLastReadPayload = {
      bookId: payload.bookId,
      chapterIndex: payload.chapterIndex,
      paragraphIndex: payload.paragraphIndex,
      audioOffsetMs: payload.audioOffsetMs,
    };
    try {
      await Promise.all([
        this.api.saveTtsProgress(payload),
        this.api.saveBookLastRead(lastRead),
      ]);
    } catch (err) {
      console.error('[TTSManager] persistProgress failed:', err);
    }
    // suppress unused-arg warnings; force is reserved for future use
    void force;
  }

  /** Most recent payload that the manager wrote to the server. Useful
   *  for UI to show "last saved" status / for the resume flow to read
   *  back the audioOffsetMs. */
  getLastSavedProgress(): TtsProgressPayload | null {
    return this.lastSavedProgress;
  }
}

let instance: TTSManager | null = null;

export function getTTSManager(): TTSManager {
  if (!instance) instance = new TTSManager();
  return instance;
}

export function initTTSManager(): TTSManager {
  instance = new TTSManager();
  return instance;
}

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Split a paragraph into ≤ maxLen-character chunks for TTS.
 * Tries to break on sentence boundaries (CJK + Western punctuation),
 * falling back to hard-cuts at whitespace if a single sentence is
 * longer than maxLen.
 */
export function splitForTts(text: string, maxLen: number): string[] {
  if (!text) return [];
  if (text.length <= maxLen) return [text];

  const sentenceEnd = /(?<=[.!?。！？；;])\s*/g;
  const sentences = text.split(sentenceEnd).filter(Boolean);
  const out: string[] = [];
  let buf = '';

  for (const s of sentences) {
    if (s.length > maxLen) {
      // Single sentence is too long — flush whatever we have, then
      // hard-split this monster on whitespace.
      if (buf) { out.push(buf); buf = ''; }
      let rest = s;
      while (rest.length > maxLen) {
        let cutAt = rest.lastIndexOf(' ', maxLen);
        if (cutAt <= 0) cutAt = maxLen; // no whitespace, hard cut
        out.push(rest.slice(0, cutAt));
        rest = rest.slice(cutAt).trimStart();
      }
      if (rest) {
        if (rest.length > maxLen) {
          // Last-resort hard cut
          out.push(rest.slice(0, maxLen));
          out.push(rest.slice(maxLen));
        } else {
          buf = rest;
        }
      }
      continue;
    }
    if ((buf + ' ' + s).trim().length > maxLen) {
      if (buf) out.push(buf);
      buf = s;
    } else {
      buf = buf ? buf + ' ' + s : s;
    }
  }
  if (buf) out.push(buf);
  return out;
}
