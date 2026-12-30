// [API 23+] player/TTSPlayer.ets — 实时 WebSocket PCM TTS 播放服务
// 核心链路：
//   1. 通过 @kit.NetworkKit webSocket 连接服务端 /ws/tts?token=JWT
//   2. 发送 start 指令，接收二进制 PCM（s16le / 单声道 / 24kHz）流
//   3. 通过 @kit.AudioKit AudioRenderer 的 writeData 回调实时喂入 PCM，边收边播
//   4. 当前段 end 到达后立即在同一连接上预取下一段，实现段间无缝连续播放
//   5. 保留 AVSession、后台长时任务、播放事件上报、进度回调等对外能力
//
// 对外 API 与旧 AVPlayer 版本保持一致，TTSScreen / TTSMiniPlayer 无需改动调用方式。

import { webSocket } from '@kit.NetworkKit';
import { audio } from '@kit.AudioKit';
import { avSession } from '@kit.AVSessionKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { common, wantAgent, WantAgent } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { getApiClient } from '../network/ApiClient';
import { getAuthToken } from '../store/AuthStore';
import { playEventRecorder, flushPlayEvents, PlayEventTrackSnapshot } from '../services/PlayEventRecorder';
import { Paragraph } from '../model/ApiModels';

// ─── 音频格式常量（与 tts-service PCM 输出一致）──────────────────────────
const PCM_SAMPLE_RATE: number = 24000;
const PCM_CHANNELS: number = 1;
const PCM_BYTES_PER_SECOND: number = PCM_SAMPLE_RATE * PCM_CHANNELS * 2; // 48000

// ─── 播放状态枚举（对齐 mobile ttsStore state）──────────────────────────
export enum TTSPlayerState {
  IDLE = 'idle',
  LOADING = 'loading',
  PLAYING = 'playing',
  PAUSED = 'paused',
  ERROR = 'error'
}

// ─── 回调类型（ArkTS 禁 call signature，用 type 别名）────────────────────
export type TTSProgressCallback = (positionMs: number, durationMs: number) => void;
export type TTSParagraphChangeCallback = (newIndex: number) => void;
export type TTSStateChangeCallback = (state: TTSPlayerState, errorMsg?: string) => void;

// ─── WebSocket 控制消息 ──────────────────────────────────────────────────
interface WsMessage {
  type: string;
  id?: string;
  format?: string;
  sampleRate?: number;
  channels?: number;
  encoding?: string;
  bytes?: number;
  durationMs?: number;
  message?: string;
  provider?: string;
  voice?: string;
}

interface WsStartPayload {
  type: string;
  id: string;
  text: string;
  provider: string;
  voice: string;
  rate: number;
  pitch: number;
  volume: number;
  format: string;
}

// 单段 PCM 流任务：字节区间按“可听 PCM 字节”累计，用于进度/段落归属计算。
interface PcmJob {
  id: string;
  paragraphIndex: number;
  text: string;
  offsetMs: number;
  skipBytes: number;
  startCumulativeBytes: number; // -1 表示尚未收到可听数据
  endCumulativeBytes: number;
  totalBytes: number;
  durationMs: number;
  ended: boolean;
}

// ─── TTS 播放器单例（@Observed 供 UI 订阅状态）────────────────────────────
@Observed
export class TTSPlayer {
  private static instance: TTSPlayer | null = null;

  // ─── 流式播放状态 ───────────────────────────────────────────────────
  private ws: webSocket.WebSocket | null = null;
  private renderer: audio.AudioRenderer | null = null;
  private rendererPaused: boolean = false;
  private pcmQueue: ArrayBuffer[] = [];
  private pcmHeadOffset: number = 0;
  private enqueuedAudibleBytes: number = 0;
  private playedBytes: number = 0;
  private silenceFrames: number = 0;
  private streamFinished: boolean = false;
  private jobs: PcmJob[] = [];
  private jobMap: Map<string, PcmJob> = new Map<string, PcmJob>();
  private wireJob: PcmJob | null = null;
  private jobSeq: number = 0;
  private currentParagraphIndex: number = 0;

  // ─── 对外状态 ───────────────────────────────────────────────────────
  public state: TTSPlayerState = TTSPlayerState.IDLE;
  public positionMs: number = 0;
  public durationMs: number = 0;
  public playbackRate: number = 1.0;

  // ─── 当前播放书籍信息（MiniPlayer 显示用）────────────────────────────
  public currentBookId: string = '';
  public bookTitle: string = '';
  public currentChapterIndex: number = -1;
  public chapterTitle: string = '';
  public coverUrl: string = '';
  public totalParagraphs: number = 0;

  // ─── 续队所需上下文 ─────────────────────────────────────────────────
  private currentParagraphs: Paragraph[] = [];
  private currentProvider: string = 'edge';
  private currentVoiceId: string = 'zh-CN-YunyangNeural';

  // ─── 回调（TTSScreen 注册，单订阅）───────────────────────────────────
  public onProgressUpdate: TTSProgressCallback | null = null;
  public onParagraphChange: TTSParagraphChangeCallback | null = null;
  public onStateChange: TTSStateChangeCallback | null = null;

  // ─── 进度轮询定时器 ────────────────────────────────────────────────
  private progressTimerId: number = -1;

  // ─── 后台播放（AVSession + AUDIO_PLAYBACK 长时任务）──────────────────
  private appContext: common.UIAbilityContext | null = null;
  private mediaSession: avSession.AVSession | null = null;
  private backgroundTaskActive: boolean = false;

  private constructor() {}

  public static shared(): TTSPlayer {
    if (!TTSPlayer.instance) {
      TTSPlayer.instance = new TTSPlayer();
    }
    return TTSPlayer.instance;
  }

  // UIAbility 启动时注入上下文，并创建/激活媒体会话（全局只需一次）
  public configure(context: common.UIAbilityContext): void {
    this.appContext = context;
    void this.initMediaSession();
  }

  private async initMediaSession(): Promise<void> {
    if (!this.appContext || this.mediaSession) {
      return;
    }
    try {
      const session: avSession.AVSession = await avSession.createAVSession(
        this.appContext, 'AudioDockTTS', 'audio');
      this.mediaSession = session;
      await session.setAVMetadata(this.buildAVMetadata());
      await session.setAVPlaybackState({
        state: avSession.PlaybackState.PLAYBACK_STATE_PAUSE
      });
      await session.activate();
      this.updateMediaSessionState();
    } catch {
      // 播控中心接入失败不影响前台播放
    }
  }

  private buildAVMetadata(): avSession.AVMetadata {
    return {
      assetId: this.currentBookId || 'audiodock-tts',
      title: this.bookTitle || '听书',
      mediaImage: this.coverUrl || '',
      artist: '声仓'
    };
  }

  private updateMediaSessionState(): void {
    const session: avSession.AVSession | null = this.mediaSession;
    if (!session) {
      return;
    }
    let state: avSession.PlaybackState = avSession.PlaybackState.PLAYBACK_STATE_PAUSE;
    if (this.state === TTSPlayerState.PLAYING) {
      state = avSession.PlaybackState.PLAYBACK_STATE_PLAY;
    } else if (this.state === TTSPlayerState.LOADING) {
      state = avSession.PlaybackState.PLAYBACK_STATE_BUFFERING;
    }
    const playbackState: avSession.AVPlaybackState = {
      state: state,
      position: { elapsedTime: Math.max(0, this.positionMs), updateTime: new Date().getTime() },
      speed: this.playbackRate
    };
    void session.setAVPlaybackState(playbackState).catch((): void => {});
  }

  // 播放时申请 AUDIO_PLAYBACK 长时任务，避免退后台被系统挂起/静音
  private startBackgroundTask(): void {
    const context: common.UIAbilityContext | null = this.appContext;
    if (!context || this.backgroundTaskActive) {
      return;
    }
    try {
      const info: wantAgent.WantAgentInfo = {
        wants: [{
          bundleName: context.abilityInfo.bundleName,
          abilityName: context.abilityInfo.name
        }],
        operationType: wantAgent.OperationType.START_ABILITY,
        requestCode: 0,
        wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      void wantAgent.getWantAgent(info).then((agent: WantAgent): Promise<void> => {
        return backgroundTaskManager.startBackgroundRunning(
          context, backgroundTaskManager.BackgroundMode.AUDIO_PLAYBACK, agent);
      }).then((): void => {
        this.backgroundTaskActive = true;
      }).catch((): void => {
        // 申请失败时仍可前台播放
      });
    } catch {
      // 静默
    }
  }

  private stopBackgroundTask(): void {
    const context: common.UIAbilityContext | null = this.appContext;
    if (!context || !this.backgroundTaskActive) {
      return;
    }
    this.backgroundTaskActive = false;
    try {
      void backgroundTaskManager.stopBackgroundRunning(context).catch((): void => {});
    } catch {
      // 静默
    }
  }

  // ─── AudioRenderer 管理 ─────────────────────────────────────────────
  private async ensureRenderer(): Promise<audio.AudioRenderer> {
    if (this.renderer) {
      if (this.rendererPaused) {
        try {
          await this.renderer.start();
          this.rendererPaused = false;
        } catch {
          // 保持既有状态
        }
      }
      return this.renderer;
    }
    const streamInfo: audio.AudioStreamInfo = {
      samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_24000,
      channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
      encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
    };
    const rendererInfo: audio.AudioRendererInfo = {
      usage: audio.StreamUsage.STREAM_USAGE_AUDIOBOOK,
      rendererFlags: 0
    };
    const options: audio.AudioRendererOptions = {
      streamInfo: streamInfo,
      rendererInfo: rendererInfo
    };
    const renderer: audio.AudioRenderer = await audio.createAudioRenderer(options);
    renderer.on('writeData', (buffer: ArrayBuffer): audio.AudioDataCallbackResult => {
      return this.onWriteData(buffer);
    });
    renderer.on('stateChange', (state: audio.AudioState): void => {
      // 状态由本类自行维护，这里仅作诊断占位
      void state;
    });
    this.renderer = renderer;
    this.rendererPaused = false;
    try {
      if (this.playbackRate !== 1.0) {
        renderer.setSpeed(this.playbackRate);
      }
    } catch {
      // 不支持/参数异常时使用默认倍速
    }
    await renderer.start();
    return renderer;
  }

  // writeData 回调：同步填充 PCM（不足部分补静音）；禁止在此调用 AudioRenderer API
  private onWriteData(buffer: ArrayBuffer): audio.AudioDataCallbackResult {
    const out: Uint8Array = new Uint8Array(buffer);
    out.fill(0);
    let written: number = 0;
    while (written < out.length && this.pcmQueue.length > 0) {
      const chunk: ArrayBuffer = this.pcmQueue[0];
      const bytes: Uint8Array = new Uint8Array(chunk);
      const available: number = bytes.length - this.pcmHeadOffset;
      const take: number = Math.min(available, out.length - written);
      out.set(bytes.subarray(this.pcmHeadOffset, this.pcmHeadOffset + take), written);
      written += take;
      this.pcmHeadOffset += take;
      this.playedBytes += take;
      if (this.pcmHeadOffset >= bytes.length) {
        this.pcmQueue.shift();
        this.pcmHeadOffset = 0;
      }
    }
    if (written > 0) {
      this.silenceFrames = 0;
      if (this.state === TTSPlayerState.LOADING) {
        this.handleFirstAudio();
      }
    } else {
      this.silenceFrames += 1;
    }
    return audio.AudioDataCallbackResult.VALID;
  }

  private handleFirstAudio(): void {
    if (this.state !== TTSPlayerState.LOADING) {
      return;
    }
    this.setState(TTSPlayerState.PLAYING);
    this.startProgressTimer();
  }

  private async pauseRendererQuietly(): Promise<void> {
    if (!this.renderer || this.rendererPaused) {
      return;
    }
    try {
      await this.renderer.pause();
      this.rendererPaused = true;
    } catch {
      // 静默
    }
  }

  // ─── WebSocket 流式链路 ──────────────────────────────────────────────
  private buildWsUrl(): string {
    const apiClient = getApiClient();
    let base: string = apiClient.serverBaseURL.replace(/\/+$/, '');
    base = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const token: string = getAuthToken() ?? '';
    return `${base}/ws/tts?token=${encodeURIComponent(token)}`;
  }

  private openSocket(startIndex: number, startOffsetMs: number): void {
    this.closeSocket();
    const ws: webSocket.WebSocket = webSocket.createWebSocket();
    this.ws = ws;
    ws.on('open', (err: BusinessError, value: Object): void => {
      void err;
      void value;
      if (this.ws !== ws) {
        return;
      }
      const job: PcmJob = this.createJob(startIndex, startOffsetMs);
      this.sendStartJob(ws, job);
    });
    ws.on('message', (err: BusinessError, value: string | ArrayBuffer): void => {
      void err;
      if (this.ws !== ws) {
        return;
      }
      if (typeof value === 'string') {
        this.handleWsText(value);
      } else {
        this.handleWsBinary(value as ArrayBuffer);
      }
    });
    ws.on('error', (err: BusinessError): void => {
      if (this.ws !== ws) {
        return;
      }
      this.onStreamError((err as BusinessError)?.message ?? '实时语音连接错误');
    });
    ws.on('close', (err: BusinessError, value: webSocket.CloseResult): void => {
      void err;
      void value;
      if (this.ws !== ws) {
        return;
      }
      if (this.state === TTSPlayerState.LOADING || this.state === TTSPlayerState.PLAYING) {
        this.onStreamError('实时语音连接已关闭');
      }
    });
    ws.connect(this.buildWsUrl()).catch((err: BusinessError): void => {
      if (this.ws !== ws) {
        return;
      }
      this.onStreamError((err as BusinessError)?.message ?? '实时语音连接失败');
    });
  }

  private closeSocket(): void {
    const ws: webSocket.WebSocket | null = this.ws;
    this.ws = null;
    this.wireJob = null;
    if (!ws) {
      return;
    }
    try {
      ws.off('open');
      ws.off('message');
      ws.off('error');
      ws.off('close');
    } catch {
      // 静默
    }
    try {
      ws.close().catch((): void => {});
    } catch {
      // 静默
    }
  }

  private createJob(paragraphIndex: number, offsetMs: number): PcmJob {
    const para: Paragraph = this.currentParagraphs[paragraphIndex];
    const samples: number = Math.round(Math.max(0, offsetMs) / 1000 * PCM_SAMPLE_RATE);
    const job: PcmJob = {
      id: `h${++this.jobSeq}`,
      paragraphIndex: paragraphIndex,
      text: para ? para.text : '',
      offsetMs: Math.max(0, offsetMs),
      skipBytes: samples * 2,
      startCumulativeBytes: -1,
      endCumulativeBytes: -1,
      totalBytes: 0,
      durationMs: 0,
      ended: false
    };
    this.jobs.push(job);
    this.jobMap.set(job.id, job);
    return job;
  }

  private sendStartJob(ws: webSocket.WebSocket, job: PcmJob): void {
    const payload: WsStartPayload = {
      type: 'start',
      id: job.id,
      text: job.text,
      provider: this.currentProvider || 'edge',
      voice: this.currentVoiceId,
      rate: 1,
      pitch: 1,
      volume: 1,
      format: 'pcm'
    };
    this.wireJob = null;
    ws.send(JSON.stringify(payload)).catch((err: BusinessError): void => {
      this.onStreamError((err as BusinessError)?.message ?? '发送实时语音请求失败');
    });
  }

  private handleWsText(raw: string): void {
    let msg: WsMessage;
    try {
      msg = JSON.parse(raw) as WsMessage;
    } catch {
      return;
    }
    const id: string = msg.id ?? '';
    if (msg.type === 'start') {
      const job: PcmJob | undefined = this.jobMap.get(id);
      if (job) {
        this.wireJob = job;
      }
      return;
    }
    if (msg.type === 'end') {
      const job: PcmJob | undefined = this.jobMap.get(id);
      if (!job) {
        return;
      }
      job.ended = true;
      job.totalBytes = msg.bytes ?? job.totalBytes;
      if (typeof msg.durationMs === 'number' && msg.durationMs > 0) {
        job.durationMs = msg.durationMs;
      } else if (job.totalBytes > 0) {
        job.durationMs = job.totalBytes / (PCM_BYTES_PER_SECOND / 1000);
      }
      if (this.wireJob === job) {
        this.wireJob = null;
      }
      if (job.paragraphIndex === this.currentParagraphIndex && job.durationMs > 0) {
        this.durationMs = job.durationMs;
      }
      // 立即在同一连接预取下一段，实现段间无缝续播
      this.startFollowingJob(job.paragraphIndex);
      return;
    }
    if (msg.type === 'cancelled') {
      const job: PcmJob | undefined = this.jobMap.get(id);
      if (job) {
        job.ended = true;
      }
      if (this.wireJob === job) {
        this.wireJob = null;
      }
      return;
    }
    if (msg.type === 'error') {
      this.onStreamError(msg.message ?? '实时语音合成失败');
    }
  }

  private startFollowingJob(afterIndex: number): void {
    if (!this.ws) {
      return;
    }
    let nextIdx: number = afterIndex + 1;
    while (nextIdx < this.currentParagraphs.length) {
      const text: string = (this.currentParagraphs[nextIdx].text || '').trim();
      if (text.length > 0) {
        break;
      }
      nextIdx++;
    }
    if (nextIdx >= this.currentParagraphs.length) {
      this.streamFinished = true;
      return;
    }
    let exists: boolean = false;
    for (let i: number = 0; i < this.jobs.length; i++) {
      if (this.jobs[i].paragraphIndex === nextIdx) {
        exists = true;
        break;
      }
    }
    if (exists) {
      return;
    }
    const job: PcmJob = this.createJob(nextIdx, 0);
    this.sendStartJob(this.ws, job);
  }

  private handleWsBinary(data: ArrayBuffer): void {
    const job: PcmJob | null = this.wireJob;
    if (!job || job.ended) {
      return;
    }
    const bytes: Uint8Array = new Uint8Array(data);
    let start: number = 0;
    if (job.skipBytes > 0) {
      const skip: number = Math.min(job.skipBytes, bytes.length);
      job.skipBytes -= skip;
      start = skip;
    }
    if (start >= bytes.length) {
      return;
    }
    // 保持偶数字节对齐（s16le 采样）
    let audibleLen: number = bytes.length - start;
    if (audibleLen % 2 === 1) {
      audibleLen -= 1;
    }
    if (audibleLen <= 0) {
      return;
    }
    const slice: ArrayBuffer = start === 0 && audibleLen === bytes.length
      ? data
      : data.slice(start, start + audibleLen);
    if (job.startCumulativeBytes < 0) {
      job.startCumulativeBytes = this.enqueuedAudibleBytes;
    }
    this.enqueuedAudibleBytes += audibleLen;
    job.endCumulativeBytes = this.enqueuedAudibleBytes;
    this.pcmQueue.push(slice);
  }

  private onStreamError(message: string): void {
    if (this.state === TTSPlayerState.ERROR || this.state === TTSPlayerState.IDLE) {
      return;
    }
    this.stopProgressTimer();
    this.closeSocket();
    this.setState(TTSPlayerState.ERROR, message);
  }

  // ─── 进度与完成判定 ──────────────────────────────────────────────────
  private estimateDurationMs(text: string): number {
    let units: number = 0;
    for (let i: number = 0; i < text.length; i++) {
      const code: number = text.charCodeAt(i);
      units += code >= 0x2e80 ? 1 : 0.3;
    }
    return Math.max(400, Math.round(units / 4.4 * 1000));
  }

  private findCurrentJob(): PcmJob | null {
    let cur: PcmJob | null = null;
    for (let i: number = 0; i < this.jobs.length; i++) {
      const job: PcmJob = this.jobs[i];
      if (job.startCumulativeBytes < 0 || job.endCumulativeBytes <= job.startCumulativeBytes) {
        continue;
      }
      if (this.playedBytes >= job.startCumulativeBytes) {
        cur = job;
        if (this.playedBytes < job.endCumulativeBytes) {
          break;
        }
      }
    }
    return cur;
  }

  private updatePositionFromBuffers(): void {
    const job: PcmJob | null = this.findCurrentJob();
    if (!job) {
      return;
    }
    if (job.paragraphIndex !== this.currentParagraphIndex) {
      this.currentParagraphIndex = job.paragraphIndex;
      this.positionMs = job.offsetMs;
      this.onParagraphChange?.(job.paragraphIndex);
    }
    const playedInJob: number = Math.max(0, this.playedBytes - job.startCumulativeBytes);
    const elapsed: number = job.offsetMs + playedInJob / (PCM_BYTES_PER_SECOND / 1000);
    const total: number = job.durationMs > 0 ? job.durationMs : this.estimateDurationMs(job.text);
    this.durationMs = total;
    this.positionMs = Math.max(0, Math.min(total, elapsed));
  }

  private checkCompletion(): void {
    if (!this.streamFinished || this.jobs.length === 0) {
      return;
    }
    const lastJob: PcmJob = this.jobs[this.jobs.length - 1];
    if (!lastJob.ended || lastJob.endCumulativeBytes < 0) {
      return;
    }
    if (this.pcmQueue.length > 0 || this.playedBytes < lastJob.endCumulativeBytes) {
      return;
    }
    if (this.silenceFrames < 2) {
      return;
    }
    // 整章播完
    this.stopProgressTimer();
    this.closeSocket();
    this.streamFinished = false;
    this.positionMs = 0;
    this.durationMs = 0;
    this.setState(TTSPlayerState.IDLE);
  }

  private startProgressTimer(): void {
    this.stopProgressTimer();
    this.progressTimerId = setInterval((): void => {
      if (this.state !== TTSPlayerState.PLAYING) {
        return;
      }
      this.updatePositionFromBuffers();
      this.onProgressUpdate?.(this.positionMs, this.durationMs);
      playEventRecorder.tick(this.playEventPercent(), true);
      this.updateMediaSessionState();
      this.checkCompletion();
    }, 300);
  }

  private stopProgressTimer(): void {
    if (this.progressTimerId >= 0) {
      clearInterval(this.progressTimerId);
      this.progressTimerId = -1;
    }
  }

  // ─── 对外：播放指定段落 ──────────────────────────────────────────────
  public async playParagraphs(
    paragraphs: Paragraph[],
    idx: number,
    bookId: string,
    provider: string,
    voiceId: string,
    startOffsetMs: number = 0,
    bookTitle: string = '',
    chapterTitle: string = '',
    coverUrl: string = '',
    chapterIndex: number = -1
  ): Promise<boolean> {
    if (idx < 0 || idx >= paragraphs.length) {
      this.setState(TTSPlayerState.IDLE);
      return false;
    }
    let startIdx: number = idx;
    while (startIdx < paragraphs.length && (paragraphs[startIdx].text || '').trim().length === 0) {
      startIdx++;
    }
    if (startIdx >= paragraphs.length) {
      this.setState(TTSPlayerState.IDLE);
      return false;
    }

    // 清理上一轮流状态（保留书籍字段，后面统一覆盖）
    this.stopProgressTimer();
    this.closeSocket();
    this.pcmQueue = [];
    this.pcmHeadOffset = 0;
    this.enqueuedAudibleBytes = 0;
    this.playedBytes = 0;
    this.silenceFrames = 0;
    this.streamFinished = false;
    this.jobs = [];
    this.jobMap.clear();
    this.wireJob = null;

    this.currentParagraphs = paragraphs;
    this.currentProvider = provider || 'edge';
    this.currentVoiceId = voiceId;
    this.currentBookId = bookId;
    this.bookTitle = bookTitle;
    this.currentChapterIndex = chapterIndex;
    this.chapterTitle = chapterTitle;
    this.coverUrl = coverUrl;
    this.totalParagraphs = paragraphs.length;
    this.currentParagraphIndex = startIdx;
    this.positionMs = Math.max(0, startOffsetMs);
    this.durationMs = 0;

    const session: avSession.AVSession | null = this.mediaSession;
    if (session) {
      void session.setAVMetadata(this.buildAVMetadata()).catch((): void => {});
    }

    this.setState(TTSPlayerState.LOADING);
    try {
      await this.ensureRenderer();
      this.openSocket(startIdx, startOffsetMs);
      return true;
    } catch (err) {
      this.setState(TTSPlayerState.ERROR, (err as Error)?.message ?? '播放器初始化失败');
      return false;
    }
  }

  // 兼容旧接口：流式模式下下一段由服务端 end 事件自动预取，这里仅保留空实现。
  public async prefetchParagraph(
    paragraphs: Paragraph[],
    idx: number,
    bookId: string,
    provider: string,
    voiceId: string
  ): Promise<void> {
    void paragraphs;
    void idx;
    void bookId;
    void provider;
    void voiceId;
  }

  public async pause(): Promise<void> {
    if (this.state !== TTSPlayerState.PLAYING) {
      return;
    }
    this.updatePositionFromBuffers();
    this.stopProgressTimer();
    await this.pauseRendererQuietly();
    this.setState(TTSPlayerState.PAUSED);
  }

  public async play(): Promise<void> {
    if (this.state !== TTSPlayerState.PAUSED) {
      return;
    }
    try {
      if (!this.renderer) {
        await this.ensureRenderer();
      } else if (this.rendererPaused) {
        await this.renderer.start();
        this.rendererPaused = false;
      }
    } catch {
      // 保持暂停状态
    }
    this.setState(TTSPlayerState.PLAYING);
    this.startProgressTimer();
  }

  public async stop(): Promise<void> {
    this.stopProgressTimer();
    playEventRecorder.end('exit', this.playEventPercent());
    flushPlayEvents();
    this.closeSocket();
    this.pcmQueue = [];
    this.pcmHeadOffset = 0;
    this.enqueuedAudibleBytes = 0;
    this.playedBytes = 0;
    this.silenceFrames = 0;
    this.streamFinished = false;
    this.jobs = [];
    this.jobMap.clear();
    this.wireJob = null;
    await this.pauseRendererQuietly();
    this.positionMs = 0;
    this.durationMs = 0;
    this.currentBookId = '';
    this.currentProvider = '';
    this.currentVoiceId = '';
    this.bookTitle = '';
    this.currentChapterIndex = -1;
    this.chapterTitle = '';
    this.coverUrl = '';
    this.totalParagraphs = 0;
    this.currentParagraphs = [];
    this.setState(TTSPlayerState.IDLE);
  }

  // 跳到当前段内指定位置：重建当前段流并丢弃 offset 之前的 PCM
  public async seekTo(ms: number): Promise<void> {
    if (this.currentParagraphs.length === 0) {
      return;
    }
    const targetMs: number = Math.max(0, ms);
    const wasPaused: boolean = this.state === TTSPlayerState.PAUSED;
    const wasPlaying: boolean = this.state === TTSPlayerState.PLAYING || this.state === TTSPlayerState.LOADING;
    if (!wasPlaying && !wasPaused) {
      this.positionMs = targetMs;
      return;
    }
    const idx: number = Math.max(0, Math.min(this.currentParagraphIndex, this.currentParagraphs.length - 1));
    this.stopProgressTimer();
    this.closeSocket();
    this.pcmQueue = [];
    this.pcmHeadOffset = 0;
    this.enqueuedAudibleBytes = 0;
    this.playedBytes = 0;
    this.silenceFrames = 0;
    this.streamFinished = false;
    this.jobs = [];
    this.jobMap.clear();
    this.wireJob = null;
    this.currentParagraphIndex = idx;
    this.positionMs = targetMs;
    this.durationMs = 0;
    if (!wasPaused) {
      this.setState(TTSPlayerState.LOADING);
    }
    try {
      await this.ensureRenderer();
      if (wasPaused) {
        await this.pauseRendererQuietly();
      }
      this.openSocket(idx, targetMs);
    } catch (err) {
      this.setState(TTSPlayerState.ERROR, (err as Error)?.message ?? '跳转失败');
    }
  }

  public async setPlaybackSpeed(rate: number): Promise<void> {
    this.playbackRate = rate;
    if (!this.renderer) {
      return;
    }
    try {
      this.renderer.setSpeed(rate);
    } catch {
      // 不支持的速度时忽略
    }
  }

  // ─── 状态变更通知 ────────────────────────────────────────────────────
  private playEventPercent(): number {
    if (this.totalParagraphs <= 0) {
      return 0;
    }
    const pct: number = Math.round(((this.currentParagraphIndex + 1) / this.totalParagraphs) * 100);
    return Math.max(0, Math.min(100, pct));
  }

  private playEventTrack(): PlayEventTrackSnapshot {
    const track: PlayEventTrackSnapshot = {
      trackId: this.currentBookId,
      albumId: '',
      artistId: '',
      trackName: this.bookTitle,
      artistName: '',
      albumName: '',
      trackType: 'AUDIOBOOK',
      duration: 100,
      cover: this.coverUrl
    };
    return track;
  }

  private syncPlayEventState(prev: TTSPlayerState, next: TTSPlayerState): void {
    const pct: number = this.playEventPercent();
    if (next === TTSPlayerState.PLAYING) {
      if (prev === TTSPlayerState.PAUSED) {
        playEventRecorder.resume(pct);
      } else if (prev !== TTSPlayerState.PLAYING) {
        playEventRecorder.start(this.playEventTrack(), pct);
      }
    } else if (next === TTSPlayerState.PAUSED) {
      playEventRecorder.pause(pct);
    } else if (next === TTSPlayerState.IDLE || next === TTSPlayerState.ERROR) {
      playEventRecorder.end(next === TTSPlayerState.IDLE ? 'complete' : 'exit', pct);
      flushPlayEvents();
    }
  }

  private setState(s: TTSPlayerState, errorMsg?: string): void {
    const prev: TTSPlayerState = this.state;
    this.state = s;
    this.syncPlayEventState(prev, s);
    if (s === TTSPlayerState.PLAYING) {
      this.startBackgroundTask();
    } else if (s === TTSPlayerState.PAUSED || s === TTSPlayerState.IDLE || s === TTSPlayerState.ERROR) {
      this.stopBackgroundTask();
    }
    this.updateMediaSessionState();
    this.onStateChange?.(s, errorMsg);
  }

  // 兼容旧接口：流式模式不维护 URL 预取缓存
  public clearPrefetchCache(): void {
  }

  // ─── 释放资源（页面销毁时调）──────────────────────────────────────────
  public async release(): Promise<void> {
    this.stopProgressTimer();
    playEventRecorder.end('exit', this.playEventPercent());
    flushPlayEvents();
    this.closeSocket();
    this.pcmQueue = [];
    this.jobs = [];
    this.jobMap.clear();
    this.currentParagraphs = [];
    this.currentBookId = '';
    this.currentProvider = '';
    this.currentVoiceId = '';
    this.bookTitle = '';
    this.currentChapterIndex = -1;
    this.chapterTitle = '';
    this.coverUrl = '';
    this.totalParagraphs = 0;
    if (this.renderer) {
      try {
        this.renderer.off('writeData');
        await this.renderer.stop();
        await this.renderer.release();
      } catch {
        // 静默
      }
      this.renderer = null;
      this.rendererPaused = false;
    }
    this.stopBackgroundTask();
    this.state = TTSPlayerState.IDLE;
  }

  // ─── 当前播放的段落索引（供 TTSScreen 读）────────────────────────────
  public getCurrentParagraphIndex(): number {
    return this.currentParagraphIndex;
  }
}
