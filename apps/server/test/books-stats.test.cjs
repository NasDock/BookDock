'use strict';

/**
 * 回归测试：GET /api/books/stats 的 BigInt 序列化。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 背景：Prisma Book.fileSize 是 BigInt，曾导致该接口 JSON.stringify 抛
 * "Do not know how to serialize a BigInt" 而返回 500。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { BooksService } = require('../dist/modules/books/books.service.js');

function createService(prisma) {
  const config = {
    get: (key) => {
      if (key === 'app.nasEbookPaths') return ['/tmp'];
      return undefined;
    },
  };
  return new BooksService(prisma, config);
}

test('getStats 将 BigInt fileSize 汇总转为 number 且可 JSON 序列化', async () => {
  const prisma = {
    book: {
      count: async () => 2,
      groupBy: async () => [
        { format: 'epub', _count: { id: 1 } },
        { format: 'txt', _count: { id: 1 } },
      ],
      aggregate: async () => ({ _sum: { fileSize: 1076181n } }),
      findMany: async () => [],
    },
  };

  const stats = await createService(prisma).getStats();

  assert.equal(stats.totalBooks, 2);
  assert.deepEqual(stats.totalFormats, { epub: 1, txt: 1 });
  assert.equal(typeof stats.totalSize, 'number');
  assert.equal(stats.totalSize, 1076181);

  // 模拟 NestJS TransformInterceptor 的 JSON 序列化
  const body = JSON.parse(JSON.stringify({ success: true, data: stats }));
  assert.equal(body.data.totalSize, 1076181);
});

test('空库时 totalSize 返回 0（number）', async () => {
  const prisma = {
    book: {
      count: async () => 0,
      groupBy: async () => [],
      aggregate: async () => ({ _sum: { fileSize: null } }),
      findMany: async () => [],
    },
  };

  const stats = await createService(prisma).getStats();

  assert.equal(stats.totalSize, 0);
  assert.equal(typeof stats.totalSize, 'number');
  assert.doesNotThrow(() => JSON.stringify(stats));
});
