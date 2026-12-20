/**
 * 回归测试：默认音色选择与 TTSManager 动态获取当前 ApiClient。
 *
 * 跑法：`pnpm --filter @bookdock/tts test`（Node 22 原生剥离 TS 类型后直接导入源码）。
 * 背景：
 * - 移动端曾把 Edge 返回列表第一项（粤语 zh-HK）当默认音色，现统一优先云扬·陆。
 * - initApiClient() 会在登录/切换服务器后替换全局实例，TTSManager 不能在构造时缓存旧实例，
 *   否则长生命周期单例会一直请求 localhost 或旧服务器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  DEFAULT_TTS_VOICE_ID,
  TTSManager,
  pickDefaultVoiceId,
} from '../src/index.ts';
import { initApiClient } from '@bookdock/api-client';

function startMockServer(onRequest) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      onRequest(req, res);
    });
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function sendJson(res, body) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

test('pickDefaultVoiceId 优先云扬·陆，其次任意中文音色，最后列表首项', () => {
  assert.equal(DEFAULT_TTS_VOICE_ID, 'zh-CN-YunyangNeural');
  assert.equal(pickDefaultVoiceId([]), DEFAULT_TTS_VOICE_ID);

  // 即使粤语排在首位，也优先选择云扬
  const withYunyang = [
    { id: 'zh-HK-WanLungNeural', language: 'zh-HK' },
    { id: 'zh-CN-YunyangNeural', language: 'zh-CN' },
    { id: 'en-US-AriaNeural', language: 'en-US' },
  ];
  assert.equal(pickDefaultVoiceId(withYunyang), 'zh-CN-YunyangNeural');

  // 没有云扬时选第一个中文音色（兼容旧字段 lang）
  assert.equal(
    pickDefaultVoiceId([
      { id: 'en-US-AriaNeural', language: 'en-US' },
      { id: 'zh-CN-XiaoxiaoNeural', language: 'zh-CN' },
      { id: 'zh-HK-HiuGaaiNeural', lang: 'zh-HK' },
    ]),
    'zh-CN-XiaoxiaoNeural',
  );
  assert.equal(
    pickDefaultVoiceId([
      { id: 'en-US-AriaNeural', language: 'en-US' },
      { id: 'zh-TW-HsiaoYuNeural', language: '' , lang: 'zh-TW' },
    ]),
    'zh-TW-HsiaoYuNeural',
  );

  // 没有任何中文音色时退回列表首项
  assert.equal(
    pickDefaultVoiceId([
      { id: 'en-US-AriaNeural', language: 'en-US' },
      { id: 'ja-JP-NanamiNeural', language: 'ja-JP' },
    ]),
    'en-US-AriaNeural',
  );
});

test('TTSManager 每次请求都使用最新的全局 ApiClient', async () => {
  const hitsA = [];
  const hitsB = [];
  const serverA = await startMockServer((req, res) => {
    hitsA.push(req.url);
    if (req.url.startsWith('/api/tts/providers')) {
      sendJson(res, {
        success: true,
        data: { providers: [{ name: 'edge', enabled: true, status: 'ok' }], default: 'edge' },
      });
      return;
    }
    sendJson(res, {
      success: true,
      data: [{ id: 'zh-CN-YunyangNeural', name: '云扬·陆', language: 'zh-CN', gender: 'male' }],
    });
  });
  const serverB = await startMockServer((req, res) => {
    hitsB.push(req.url);
    if (req.url.startsWith('/api/tts/providers')) {
      sendJson(res, {
        success: true,
        data: { providers: [{ name: 'mi', enabled: true, status: 'ok' }], default: 'mi' },
      });
      return;
    }
    sendJson(res, {
      success: true,
      data: [{ id: 'zh-CN-XiaoxiaoNeural', name: '晓晓·陆', language: 'zh-CN', gender: 'female' }],
    });
  });

  try {
    // 先初始化 A，构造长生命周期 manager，再切换到 B（模拟登录/切换服务器）
    initApiClient({ baseURL: `${serverA.url}/api` });
    const manager = new TTSManager();
    initApiClient({ baseURL: `${serverB.url}/api` });

    const providers = await manager.loadProviders();
    assert.deepEqual(providers.map((p) => p.name), ['mi']);
    assert.deepEqual(hitsA, []);
    assert.deepEqual(hitsB, ['/api/tts/providers']);

    const voices = await manager.loadVoices('edge', 'zh-CN');
    assert.deepEqual(voices.map((v) => v.id), ['zh-CN-XiaoxiaoNeural']);
    assert.deepEqual(manager.getAvailableVoices().map((v) => v.id), ['zh-CN-XiaoxiaoNeural']);
    assert.equal(manager.getVoicesProvider(), 'edge');
    assert.deepEqual(hitsA, []);
    assert.deepEqual(hitsB, [
      '/api/tts/providers',
      '/api/tts/voices?provider=edge&language=zh-CN',
    ]);

    // 再切回 A：后续请求应打到 A，B 不再收到新请求
    initApiClient({ baseURL: `${serverA.url}/api` });
    await manager.loadVoices('mi');
    assert.deepEqual(hitsA, ['/api/tts/voices?provider=mi']);
    assert.equal(hitsB.length, 2);
  } finally {
    await serverA.close();
    await serverB.close();
  }
});
