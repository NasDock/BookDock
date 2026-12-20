'use strict';

/**
 * 回归测试：客户端连通性探测 GET /hello 与全局 BigInt 序列化兜底。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 背景：
 * - 桌面/移动/鸿蒙端登录前统一探测根路径 GET /hello（不带 /api 前缀），
 *   必须免鉴权且不被全局 /api 前缀改写；
 * - main.ts 安装 BigInt.prototype.toJSON 全局兜底，避免 Prisma BigInt 导致 500。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { UnauthorizedException } = require('@nestjs/common');
const { HealthController } = require('../dist/health.controller.js');
const { ApiTokenGuard } = require('../dist/common/guards/api-token.guard.js');
const {
  installBigIntJsonSerialization,
} = require('../dist/common/utils/bigint-json.js');

function makeCtx(url, { headers = {}, query = {} } = {}) {
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({ originalUrl: url, url, headers, query }),
    }),
  };
}

test('HealthController 提供 /health 与根路径 /hello 两个探针', () => {
  const controller = new HealthController();

  for (const payload of [controller.check(), controller.hello()]) {
    assert.equal(payload.status, 'ok');
    assert.equal(payload.service, 'bookdock-api');
    assert.ok(!Number.isNaN(Date.parse(payload.timestamp)));
  }
});

test('ApiTokenGuard 放行无 token 的 /hello 与健康检查探针', async () => {
  const guard = new ApiTokenGuard({}, {}, { get: () => undefined });

  assert.equal(await guard.canActivate(makeCtx('/hello')), true);
  assert.equal(await guard.canActivate(makeCtx('/hello?from=desktop')), true);
  // 末尾斜杠归一化后同样命中白名单
  assert.equal(await guard.canActivate(makeCtx('/hello/')), true);
  assert.equal(await guard.canActivate(makeCtx('/api/health')), true);
  assert.equal(await guard.canActivate(makeCtx('/api/tts/health')), true);
});

test('ApiTokenGuard 不会因 /hello 前缀而放宽其它接口鉴权', async () => {
  const guard = new ApiTokenGuard({}, {}, { get: () => undefined });

  await assert.rejects(
    () => guard.canActivate(makeCtx('/hello/extra')),
    (err) => err instanceof UnauthorizedException,
  );
  await assert.rejects(
    () => guard.canActivate(makeCtx('/api/books')),
    (err) => err instanceof UnauthorizedException,
  );
});

test('installBigIntJsonSerialization 让 BigInt 可被 JSON.stringify 且保持幂等', () => {
  const original = BigInt.prototype.toJSON;
  try {
    delete BigInt.prototype.toJSON;
    assert.throws(() => JSON.stringify({ size: 1024n }), /BigInt/);

    installBigIntJsonSerialization();
    assert.equal(JSON.stringify({ size: 1024n }), '{"size":1024}');
    // 重复调用不改变行为
    installBigIntJsonSerialization();
    assert.equal(JSON.stringify({ sizes: [0n, 123n] }), '{"sizes":[0,123]}');
  } finally {
    if (original === undefined) {
      delete BigInt.prototype.toJSON;
    } else {
      BigInt.prototype.toJSON = original;
    }
  }
});
