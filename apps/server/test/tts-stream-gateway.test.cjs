'use strict';

/**
 * TTS WebSocket 网关回归测试：鉴权、JSON 控制消息转发、二进制音频透传与用量记录。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocket, WebSocketServer } = require('ws');
const { TtsStreamGateway } = require('../dist/modules/tts/tts-stream.gateway.js');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function waitFor(predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const v = predicate();
      if (v) {
        clearInterval(timer);
        resolve(v);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('timeout waiting for condition'));
      }
    }, 10);
  });
}

test('WebSocket 网关转发 start/二进制/end 并记录流式用量', async () => {
  // 1. 模拟 Python tts-service 的 /ws/tts
  const backendHttp = http.createServer();
  const wss = new WebSocketServer({ server: backendHttp, path: '/ws/tts' });
  const received = [];
  wss.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString());
      received.push(msg);
      if (msg.type === 'start') {
        ws.send(JSON.stringify({ type: 'start', id: msg.id, format: 'pcm', sampleRate: 24000 }));
        ws.send(Buffer.from([1, 2, 3, 4, 5, 6, 7]), { binary: true });
        ws.send(JSON.stringify({ type: 'end', id: msg.id, format: 'pcm', bytes: 7 }));
      }
    });
  });
  const backendPort = await listen(backendHttp);

  // 2. 模拟 HTTP server + 网关依赖
  const httpServer = http.createServer();
  const port = await listen(httpServer);
  const usage = [];
  const config = {
    get: (key) => {
      if (key === 'app.ttsServiceUrl') return `http://127.0.0.1:${backendPort}`;
      if (key === 'app.jwtSecret') return 'test-secret';
      return undefined;
    },
  };
  const jwtService = {
    verifyAsync: async (token) => {
      if (token !== 'good-token') throw new Error('bad token');
      return { sub: 'user-1' };
    },
  };
  const ttsService = {
    recordStreamingUsage: async (userId, seconds) => usage.push({ userId, seconds }),
  };
  const gateway = new TtsStreamGateway(
    { httpAdapter: { getHttpServer: () => httpServer } },
    jwtService,
    config,
    ttsService,
  );
  gateway.onApplicationBootstrap();

  try {
    // 3. 未带 token 应被拒绝（401）
    await assert.rejects(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/tts`);
        ws.on('open', () => resolve(ws));
        ws.on('error', (err) => reject(err));
      }),
      /401/,
    );

    // 4. 带合法 token 连接并发送任务
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/tts?token=good-token`);
    const messages = [];
    const binaryChunks = [];
    const gotEnd = new Promise((resolve) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) binaryChunks.push(Buffer.from(data));
        else {
          const msg = JSON.parse(data.toString());
          messages.push(msg);
          if (msg.type === 'end') resolve(msg);
        }
      });
    });
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    ws.send(JSON.stringify({ type: 'start', id: 'job-1', text: '你好', provider: 'edge', voice: 'zh-CN-YunyangNeural' }));
    const endMsg = await gotEnd;
    ws.close();

    assert.equal(endMsg.id, 'job-1');
    assert.equal(messages[0].type, 'start');
    assert.deepEqual(Buffer.concat(binaryChunks), Buffer.from([1, 2, 3, 4, 5, 6, 7]));
    assert.equal(received[0].type, 'start');
    assert.equal(received[0].text, '你好');
    await waitFor(() => usage.length > 0);
    assert.equal(usage[0].userId, 'user-1');
    assert.ok(Math.abs(usage[0].seconds - 7 / 48000) < 1e-9);
  } finally {
    gateway.onModuleDestroy();
    await new Promise((r) => httpServer.close(r));
    wss.close();
    await new Promise((r) => backendHttp.close(r));
  }
});

test('WebSocket 网关拒绝空文本并透传错误', async () => {
  const backendHttp = http.createServer();
  const wss = new WebSocketServer({ server: backendHttp, path: '/ws/tts' });
  const backendPort = await listen(backendHttp);

  const httpServer = http.createServer();
  const port = await listen(httpServer);
  const gateway = new TtsStreamGateway(
    { httpAdapter: { getHttpServer: () => httpServer } },
    { verifyAsync: async () => ({ sub: 'u1' }) },
    { get: (k) => (k === 'app.ttsServiceUrl' ? `http://127.0.0.1:${backendPort}` : 's') },
    { recordStreamingUsage: async () => {} },
  );
  gateway.onApplicationBootstrap();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/tts?token=x`);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    const errPromise = new Promise((resolve) => {
      ws.on('message', (data) => resolve(JSON.parse(data.toString())));
    });
    ws.send(JSON.stringify({ type: 'start', id: 'job-2', text: '   ' }));
    const err = await errPromise;
    ws.close();
    assert.equal(err.type, 'error');
    assert.match(err.message, /text is empty/);
  } finally {
    gateway.onModuleDestroy();
    await new Promise((r) => httpServer.close(r));
    wss.close();
    await new Promise((r) => backendHttp.close(r));
  }
});
