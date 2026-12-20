'use strict';

/**
 * 回归测试：TTS 健康检查代理 + 默认端口。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 背景：本地开发 TTS 默认端口 5000 会被 macOS AirPlay Receiver 占用并返回 403，
 * 现统一默认 5001，并新增 GET /api/tts/health 用于定位 server 到 tts-service 的连通性。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { TtsService } = require('../dist/modules/tts/tts.service.js');

function createService(url) {
  const config = {
    get: (key) => {
      if (key === 'app.ttsServiceUrl') return url;
      if (key === 'app.ttsAudioCacheDir') return '/tmp/bookdock-tts-health-test';
      return undefined;
    },
  };
  return new TtsService({}, config);
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

test('getHealth 在 tts-service /health 正常时返回 ok 并透传 providers', async () => {
  const { server, port } = await startMockServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        providers: [{ name: 'edge', enabled: true, status: 'ok' }],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const svc = createService(`http://127.0.0.1:${port}`);
    const health = await svc.getHealth();
    assert.equal(health.status, 'ok');
    assert.equal(health.url, `http://127.0.0.1:${port}`);
    assert.equal(health.providers.length, 1);
    assert.equal(health.providers[0].name, 'edge');
  } finally {
    server.close();
  }
});

test('getHealth 在 provider 降级时返回 degraded', async () => {
  const { server, port } = await startMockServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      status: 'degraded',
      providers: [{ name: 'edge', enabled: false, status: 'disabled' }],
    }));
  });

  try {
    const health = await createService(`http://127.0.0.1:${port}`).getHealth();
    assert.equal(health.status, 'degraded');
  } finally {
    server.close();
  }
});

test('getHealth 在 tts-service 不可达（如端口被其它服务占用返回 403）时返回 unreachable', async () => {
  // 先占用再立即释放端口，得到一个必定拒绝连接的地址
  const { server, port } = await startMockServer((req, res) => {
    res.writeHead(403);
    res.end('Forbidden');
  });
  await new Promise((resolve) => server.close(resolve));

  const health = await createService(`http://127.0.0.1:${port}`).getHealth();
  assert.equal(health.status, 'unreachable');
  assert.ok(health.error);
});

test('默认 TTS 配置指向 5001（避开 macOS AirPlay 占用的 5000）且 tts-service 默认端口一致', () => {
  const prevUrl = process.env.TTS_SERVICE_URL;
  delete process.env.TTS_SERVICE_URL;
  // 避免注册配置时读写 /data/db 下的 JWT 密钥文件
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  try {
    const { AppConfig } = require('../dist/config/app.config.js');
    const cfg = AppConfig();
    assert.equal(cfg.ttsServiceUrl, 'http://localhost:5001');
  } finally {
    if (prevUrl !== undefined) process.env.TTS_SERVICE_URL = prevUrl;
  }

  const fs = require('node:fs');
  const path = require('node:path');
  const mainPy = fs.readFileSync(
    path.resolve(__dirname, '../../..', 'tts-service/app/main.py'),
    'utf-8',
  );
  assert.match(mainPy, /os\.environ\.get\("TTS_PORT", "5001"\)/);
});

test('GET /api/tts/health 与 /api/health 同为公开探针：无 token 放行，普通 TTS 接口仍需鉴权', async () => {
  const { UnauthorizedException } = require('@nestjs/common');
  const { ApiTokenGuard } = require('../dist/common/guards/api-token.guard.js');
  const guard = new ApiTokenGuard({}, {}, { get: () => undefined });
  const makeCtx = (url) => ({
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({ originalUrl: url, headers: {}, query: {} }),
    }),
  });

  // 文档排查命令 `curl http://localhost:8088/api/tts/health` 不带 token，必须放行
  assert.equal(await guard.canActivate(makeCtx('/api/tts/health')), true);
  assert.equal(await guard.canActivate(makeCtx('/api/tts/health?verbose=1')), true);

  // 其他 TTS 接口仍受全局鉴权保护
  await assert.rejects(
    () => guard.canActivate(makeCtx('/api/tts/voices')),
    (err) => err instanceof UnauthorizedException,
  );
});
