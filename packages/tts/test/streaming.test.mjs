/**
 * PcmStreamEngine 调度逻辑回归测试（用内存中的 WebSocket / AudioContext 替身）。
 * 跑法：`pnpm --filter @bookdock/tts test`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PcmStreamEngine } from '../src/streaming.ts';

class FakeAudioContext {
  static last = null;
  constructor() {
    this.currentTime = 0;
    this.state = 'running';
    this.destination = {};
    this.scheduled = [];
    this.sources = [];
    this.gainValue = 1;
    FakeAudioContext.last = this;
  }
  createGain() {
    return {
      gain: { value: 1, setValueAtTime: (v) => { this.gainValue = v; } },
      connect: () => {},
    };
  }
  createBuffer(channels, length, sampleRate) {
    return {
      duration: length / sampleRate,
      numberOfChannels: channels,
      length,
      getChannelData: () => new Float32Array(length),
    };
  }
  createBufferSource() {
    const src = {
      buffer: null,
      playbackRate: { value: 1 },
      onended: null,
      connect: () => {},
      disconnect: () => {},
      stop: () => {},
      start: (at) => {
        this.scheduled.push({ at, dur: src.buffer.duration / src.playbackRate.value });
        this.sources.push(src);
      },
    };
    return src;
  }
  async suspend() { this.state = 'suspended'; }
  async resume() { this.state = 'running'; }
}

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.closed = false;
    FakeWebSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
      this._openCb?.();
    }, 0);
  }
  addEventListener(type, cb) {
    if (type === 'open') this._openCb = cb;
  }
  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (msg.type !== 'start') return;
    setTimeout(() => {
      if (this.closed) return;
      this.onmessage?.({ data: JSON.stringify({ type: 'start', id: msg.id, format: 'pcm' }) });
      // 每个段落推送 2 帧，每帧 1200 samples（0.05s @24kHz）
      const frame = new Int16Array(1200).buffer;
      this.onmessage?.({ data: frame.slice(0) });
      this.onmessage?.({ data: frame.slice(0) });
      this.onmessage?.({ data: JSON.stringify({ type: 'end', id: msg.id, format: 'pcm', bytes: 4800, durationMs: 100 }) });
    }, 0);
  }
  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('PcmStreamEngine 按序调度 PCM、跨段无缝并触发结束回调', async () => {
  const prevWindow = globalThis.window;
  const prevWS = globalThis.WebSocket;
  globalThis.window = { AudioContext: FakeAudioContext };
  globalThis.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  try {
    const events = { start: 0, paragraphs: [], progress: [], end: 0, errors: [] };
    const engine = new PcmStreamEngine();
    await engine.play({
      wsUrl: 'ws://test/ws/tts?token=t',
      paragraphs: ['第一段文字。', '第二段文字。'],
      startIndex: 0,
      startOffsetSec: 0,
      config: { provider: 'edge', voiceId: 'zh-CN-YunyangNeural', rate: 1, pitch: 1, volume: 1 },
      callbacks: {
        onStart: () => { events.start += 1; },
        onParagraphChange: (idx) => { events.paragraphs.push(idx); },
        onProgress: (p) => { events.progress.push({ ...p }); },
        onEnd: () => { events.end += 1; },
        onError: (e) => { events.errors.push(e); },
      },
    });
    await wait(30);
    const ctx = FakeAudioContext.last;
    assert.ok(ctx, 'AudioContext 已创建');
    assert.equal(events.start, 1, 'onStart 只触发一次');
    assert.equal(events.errors.length, 0);
    // 两段各 2 帧 => 4 个 source 被调度，且时间连续无重叠
    assert.equal(ctx.scheduled.length, 4);
    for (let i = 1; i < ctx.scheduled.length; i++) {
      const prev = ctx.scheduled[i - 1];
      assert.ok(Math.abs(ctx.scheduled[i].at - (prev.at + prev.dur)) < 1e-6, `第 ${i} 帧应紧跟前一帧`);
    }
    // 第一段已结束就立即预取第二段（同一 socket 发送了 2 个 start）
    const ws = FakeWebSocket.instances[0];
    assert.equal(ws.sent.filter((m) => m.type === 'start').length, 2);
    assert.equal(ws.sent[0].format, 'pcm');

    // 推进音频时钟进入第二段
    ctx.currentTime = 0.18;
    await wait(140);
    assert.deepEqual(events.paragraphs, [1]);
    const lastProgress = events.progress[events.progress.length - 1];
    assert.equal(lastProgress.paragraphIndex, 1);
    assert.ok(lastProgress.paragraphProgress > 0 && lastProgress.paragraphProgress <= 1);

    // 推进到结尾之后，应触发 onEnd 且关闭 socket
    ctx.currentTime = 0.3;
    await wait(140);
    assert.equal(events.end, 1);
    assert.equal(ws.closed, true);
  } finally {
    globalThis.window = prevWindow;
    globalThis.WebSocket = prevWS;
  }
});

test('PcmStreamEngine 支持段内偏移：跳过开头 PCM 并从偏移处继续播放', async () => {
  const prevWindow = globalThis.window;
  const prevWS = globalThis.WebSocket;
  globalThis.window = { AudioContext: FakeAudioContext };
  globalThis.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  try {
    const events = { start: 0, end: 0, errors: [] };
    const engine = new PcmStreamEngine();
    await engine.play({
      wsUrl: 'ws://test/ws/tts?token=t',
      paragraphs: ['只有一段文字。'],
      startIndex: 0,
      startOffsetSec: 0.03, // 跳过 720 samples = 1440 bytes，第一帧(2400 bytes)只剩 960 bytes=480 samples
      config: { provider: 'edge', voiceId: 'v', rate: 1, pitch: 1, volume: 1 },
      callbacks: {
        onStart: () => { events.start += 1; },
        onEnd: () => { events.end += 1; },
        onError: (e) => { events.errors.push(e); },
      },
    });
    await wait(30);
    const ctx = FakeAudioContext.last;
    assert.equal(events.errors.length, 0);
    assert.equal(ctx.scheduled.length, 2);
    // 第一帧被裁掉一半多：0.02s；第二帧完整 0.05s
    assert.ok(Math.abs(ctx.scheduled[0].dur - 0.02) < 1e-6);
    assert.ok(Math.abs(ctx.scheduled[1].dur - 0.05) < 1e-6);
    const offset = engine.getCurrentOffsetSec();
    assert.ok(offset >= 0.03 && offset < 0.05);
    engine.stop();
  } finally {
    globalThis.window = prevWindow;
    globalThis.WebSocket = prevWS;
  }
});
