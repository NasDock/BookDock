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

/** 首帧后断流的 WebSocket：首帧立即推送，剩余帧与 end 由 _pending() 手动触发。 */
class StallWebSocket extends FakeWebSocket {
  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    if (msg.type !== 'start') return;
    const pushText = (o) => this.onmessage?.({ data: JSON.stringify(o) });
    const pushFrame = () => this.onmessage?.({ data: new Int16Array(1200).buffer });
    pushText({ type: 'start', id: msg.id, format: 'pcm' });
    pushFrame(); // 首帧 1200 samples = 0.05s
    this._pending = () => {
      pushFrame();
      pushText({ type: 'end', id: msg.id, format: 'pcm', bytes: 4800, durationMs: 100 });
    };
  }
}

test('PcmStreamEngine 断流时进度冻结在已缓冲位置，恢复后不回跳也不误报 100%', async () => {
  const prevWindow = globalThis.window;
  const prevWS = globalThis.WebSocket;
  globalThis.window = { AudioContext: FakeAudioContext };
  globalThis.WebSocket = StallWebSocket;
  // FakeWebSocket 构造函数把实例注册到基类静态数组上，这里让两者指向同一个数组
  FakeWebSocket.instances = [];
  StallWebSocket.instances = FakeWebSocket.instances;
  let engine = null;
  try {
    const events = { progress: [], end: 0, errors: [] };
    engine = new PcmStreamEngine();
    await engine.play({
      wsUrl: 'ws://test/ws/tts?token=t',
      paragraphs: ['断流测试段落。'],
      startIndex: 0,
      startOffsetSec: 0,
      config: { provider: 'edge', voiceId: 'v', rate: 1, pitch: 1, volume: 1 },
      callbacks: {
        onProgress: (p) => { events.progress.push({ ...p }); },
        onEnd: () => { events.end += 1; },
        onError: (e) => { events.errors.push(e); },
      },
    });
    await wait(30);
    const ctx = FakeAudioContext.last;
    const ws = StallWebSocket.instances[0];
    assert.equal(events.errors.length, 0);
    assert.equal(ctx.scheduled.length, 1, '首帧已调度');

    // 正常播放 0.02s（首帧位于 0.06~0.11）
    ctx.currentTime = 0.08;
    await wait(120);
    let last = events.progress[events.progress.length - 1];
    assert.ok(Math.abs(last.paragraphElapsedSec - 0.02) < 1e-3, `正常进度应约 0.02，实际 ${last.paragraphElapsedSec}`);

    // 断流：时钟推进到 0.40，已远超已调度末端 0.11，且 end 尚未到达
    ctx.currentTime = 0.40;
    await wait(150);
    last = events.progress[events.progress.length - 1];
    assert.ok(Math.abs(last.paragraphElapsedSec - 0.05) < 1e-3, `断流应冻结在 0.05，实际 ${last.paragraphElapsedSec}`);
    assert.ok(last.paragraphProgress < 1, `断流不应显示 100%，实际 ${last.paragraphProgress}`);
    assert.ok(
      Math.abs(engine.getCurrentOffsetSec() - 0.05) < 1e-3,
      `断流时读取的偏移应为真实已播 0.05，实际 ${engine.getCurrentOffsetSec()}`,
    );

    // 恢复：剩余 0.05s 帧与 end 到达（应顺延到 now+0.02=0.42 之后，不重叠）
    ws._pending();
    assert.equal(ctx.scheduled.length, 2);
    const second = ctx.scheduled[1];
    assert.ok(second.at >= 0.42 - 1e-6, `恢复帧应顺延到 0.42 之后，实际 ${second.at}`);
    await wait(120);
    last = events.progress[events.progress.length - 1];
    assert.ok(last.paragraphElapsedSec >= 0.05 - 1e-6, `恢复瞬间进度不得回跳，实际 ${last.paragraphElapsedSec}`);

    // 播完剩余音频后触发结束
    ctx.currentTime = 0.48;
    await wait(150);
    assert.equal(events.end, 1, '最后音频播完应触发 onEnd');

    // 全程进度单调不回退、不超过总时长 0.1s
    const elapsedList = events.progress.map((p) => p.paragraphElapsedSec);
    for (let i = 1; i < elapsedList.length; i++) {
      assert.ok(elapsedList[i] >= elapsedList[i - 1] - 1e-6, `进度回退：${elapsedList[i - 1]} -> ${elapsedList[i]}`);
    }
    assert.ok(Math.max(...elapsedList) <= 0.1 + 1e-6, `进度不应超过总时长，实际 ${Math.max(...elapsedList)}`);
  } finally {
    engine?.stop();
    globalThis.window = prevWindow;
    globalThis.WebSocket = prevWS;
  }
});
