'use strict';

/**
 * 回归测试：TTS 服务商/音色列表代理的缓存与内置回退。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 背景：Python tts-service 不可达、超时或微软音色接口被拒时，/tts/providers 与
 * /tts/voices 必须返回可用兜底数据；成功结果缓存 6 小时，回退结果仅缓存 60 秒
 * 以便网络恢复后尽快重试在线列表。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { TtsService } = require('../dist/modules/tts/tts.service.js');
const { TtsQuotaGuard } = require('../dist/modules/tts/tts-quota.guard.js');

function createService(url) {
  const config = {
    get: (key) => {
      if (key === 'app.ttsServiceUrl') return url;
      if (key === 'app.ttsAudioCacheDir') return '/tmp/bookdock-tts-voices-test';
      return undefined;
    },
  };
  const svc = new TtsService({}, config);
  // 回退路径会打 warn/error 日志，测试里静音保持输出干净
  svc.logger.warn = () => {};
  svc.logger.error = () => {};
  return svc;
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function getClosedPortUrl() {
  const { server, url } = await startMockServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.close(r));
  return url;
}

test('getProviders 成功结果缓存 60 秒，过期后重新请求', async () => {
  const hits = [];
  const payload = {
    providers: [
      { name: 'edge', enabled: true, status: 'ok' },
      { name: 'mi', enabled: true, status: 'needs_config' },
    ],
    default: 'edge',
  };
  const mock = await startMockServer((req, res) => {
    hits.push(req.url);
    json(res, 200, payload);
  });

  try {
    const svc = createService(mock.url);
    assert.deepEqual(await svc.getProviders(), payload);
    assert.deepEqual(await svc.getProviders(), payload);
    assert.equal(hits.length, 1);
    assert.ok(svc.providersCache.expiresAt - Date.now() > 30 * 1000);
    assert.ok(svc.providersCache.expiresAt - Date.now() <= 60 * 1000);

    svc.providersCache.expiresAt = Date.now() - 1;
    assert.deepEqual(await svc.getProviders(), payload);
    assert.equal(hits.length, 2);
  } finally {
    await mock.close();
  }
});

test('getProviders 在服务不可达、5xx 或响应结构异常时回退 default=edge', async () => {
  const expected = {
    providers: [{ name: 'edge', enabled: true, status: 'degraded' }],
    default: 'edge',
  };

  // 5xx
  let mock = await startMockServer((req, res) => json(res, 500, { error: 'boom' }));
  try {
    const svc = createService(mock.url);
    assert.deepEqual(await svc.getProviders(), expected);
    assert.equal(svc.providersCache, null);
  } finally {
    await mock.close();
  }

  // providers 字段缺失 / 非数组
  mock = await startMockServer((req, res) => json(res, 200, { providers: 'bad' }));
  try {
    assert.deepEqual(await createService(mock.url).getProviders(), expected);
  } finally {
    await mock.close();
  }

  // 连接被拒绝
  const closedUrl = await getClosedPortUrl();
  assert.deepEqual(await createService(closedUrl).getProviders(), expected);
});

test('getVoicesByProvider 透传 language 参数并缓存成功结果 6 小时', async () => {
  const hits = [];
  const liveVoices = [
    { id: 'zh-CN-YunyangNeural', name: '云扬·陆', language: 'zh-CN', gender: 'male' },
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓·陆', language: 'zh-CN', gender: 'female' },
  ];
  const mock = await startMockServer((req, res) => {
    const parsed = new URL(req.url, 'http://localhost');
    hits.push({ path: parsed.pathname, language: parsed.searchParams.get('language') });
    if (parsed.pathname === '/providers/edge/voices') {
      json(res, 200, { provider: 'edge', voices: liveVoices });
      return;
    }
    json(res, 404, { detail: 'not found' });
  });

  try {
    const svc = createService(mock.url);

    const first = await svc.getVoicesByProvider('edge', 'zh-CN');
    assert.deepEqual(first, liveVoices);
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0], { path: '/providers/edge/voices', language: 'zh-CN' });

    // 同一 provider + language 命中缓存
    assert.deepEqual(await svc.getVoicesByProvider('edge', 'zh-CN'), liveVoices);
    assert.equal(hits.length, 1);

    const entry = svc.voicesCache.get('edge|zh-cn');
    assert.ok(entry);
    assert.ok(entry.expiresAt - Date.now() > 5 * 60 * 60 * 1000);
    assert.ok(entry.expiresAt - Date.now() <= 6 * 60 * 60 * 1000);

    // 不同 language 使用独立缓存键
    await svc.getVoicesByProvider('edge', 'zh-HK');
    assert.equal(hits.length, 2);
    assert.deepEqual(hits[1], { path: '/providers/edge/voices', language: 'zh-HK' });

    // 不传 language 时不带 query
    await svc.getVoicesByProvider('edge');
    assert.equal(hits.length, 3);
    assert.deepEqual(hits[2], { path: '/providers/edge/voices', language: null });
  } finally {
    await mock.close();
  }
});

test('getVoicesByProvider 在 tts-service 不可达时回退内置 Edge 中文音色表', async () => {
  const closedUrl = await getClosedPortUrl();
  const svc = createService(closedUrl);

  const all = await svc.getVoicesByProvider('edge');
  assert.equal(all.length, 28);
  assert.equal(new Set(all.map((v) => v.id)).size, 28);
  assert.equal(all[0].id, 'zh-CN-XiaoxiaoNeural');
  assert.equal(all[0].name, '晓晓·陆');
  assert.equal(all[0].description, 'Microsoft Edge TTS — zh-CN');
  assert.ok(all.some((v) => v.id === 'zh-HK-HiuGaaiNeural' && v.language === 'zh-HK'));
  assert.ok(all.some((v) => v.id === 'zh-TW-YunJheNeural' && v.language === 'zh-TW'));
  assert.equal(all.filter((v) => v.language === 'zh-CN').length, 22);

  // 回退缓存只保留 60 秒，便于稍后重试在线列表
  const entry = svc.voicesCache.get('edge|');
  assert.ok(entry);
  assert.ok(entry.expiresAt - Date.now() <= 60 * 1000);
  assert.ok(entry.expiresAt - Date.now() > 50 * 1000);

  // 按语言前缀过滤（大小写不敏感）
  const hk = await svc.getVoicesByProvider('edge', 'zh-HK');
  assert.equal(hk.length, 3);
  assert.ok(hk.every((v) => v.language === 'zh-HK'));

  const cn = await svc.getVoicesByProvider('edge', 'ZH-cn');
  assert.equal(cn.length, 22);
  assert.ok(cn.every((v) => v.language === 'zh-CN'));

  assert.deepEqual(await svc.getVoicesByProvider('edge', 'en-US'), []);
});

test('getVoicesByProvider 在返回空列表/异常结构时回退，非 edge 服务商回退为空数组', async () => {
  let mock = await startMockServer((req, res) => json(res, 200, { voices: [] }));
  try {
    const svc = createService(mock.url);
    const voices = await svc.getVoicesByProvider('edge');
    assert.equal(voices.length, 28);
    assert.equal(voices[0].id, 'zh-CN-XiaoxiaoNeural');
  } finally {
    await mock.close();
  }

  mock = await startMockServer((req, res) => json(res, 200, { voices: 'bad' }));
  try {
    const svc = createService(mock.url);
    assert.equal((await svc.getVoicesByProvider('edge')).length, 28);
  } finally {
    await mock.close();
  }

  const closedUrl = await getClosedPortUrl();
  assert.deepEqual(await createService(closedUrl).getVoicesByProvider('mi'), []);
});

test('TtsQuotaGuard 对已登录用户放行（鉴权由 JwtAuthGuard 负责）', () => {
  const guard = new TtsQuotaGuard();
  assert.equal(guard.canActivate({}), true);
  assert.equal(guard.canActivate({ switchToHttp: () => { throw new Error('unused'); } }), true);
});
