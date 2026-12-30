'use strict';

/**
 * 书库分页查询回归测试：GET /api/books 的分页参数下推。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 覆盖：
 *   - limit 上限 200 与稳定排序（字段 + id 二级排序）
 *   - progress（unread/reading/completed）过滤下推到 readingProgress 关联
 *   - search 同时匹配书名/作者，author 独立过滤
 *   - sortBy=lastRead 时按阅读时间 + createdAt 分段拼接分页
 *   - 全库 stats（不受筛选条件影响）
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

function rawBook(id, extra = {}) {
  return {
    id,
    title: `Book ${id}`,
    author: `Author ${id}`,
    language: 'zh',
    format: 'epub',
    filePath: `${id}.epub`,
    fileSize: 1024n,
    metadata: '{}',
    readCount: 0,
    downloadCount: 0,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    bookTags: [],
    bookAuthors: [],
    ...extra,
  };
}

/** 根据 where 中的阅读状态条件返回不同的全库计数 */
function makeCount(total, readingCount, completedCount) {
  return async ({ where }) => {
    if (where?.readingProgress?.some) {
      const pct = where.readingProgress.some.progressPct || {};
      if (pct.gte !== undefined) return completedCount;
      if (pct.lt !== undefined) return readingCount;
    }
    if (where?.readingProgress?.none) {
      return total - readingCount - completedCount;
    }
    return total;
  };
}

test('findAll 分页 limit 上限 200，并按字段 + id 二级排序', async () => {
  const bookCalls = [];
  const prisma = {
    book: {
      count: makeCount(3, 1, 1),
      findMany: async (args) => {
        bookCalls.push(args);
        return [rawBook('b1')];
      },
    },
    readingProgress: { findMany: async () => [] },
  };

  const result = await createService(prisma).findAll(
    { page: 1, limit: 500, sortBy: 'addedAt' },
    'u1',
  );

  const pageCall = bookCalls.find((c) => c.include);
  assert.equal(pageCall.take, 200);
  assert.equal(pageCall.skip, 0);
  assert.deepEqual(pageCall.orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
  assert.equal(result.page, 1);
  assert.equal(result.limit, 200);
  assert.equal(result.total, 3);
  assert.equal(result.totalPages, 1);
  // 全库阅读状态统计（total=3, reading=1, completed=1 → unread=1）
  assert.deepEqual(result.stats, { total: 3, unread: 1, reading: 1, completed: 1 });
});

test('findAll 将 progress 过滤下推到当前用户的 readingProgress 关联', async () => {
  for (const [progress, expected] of [
    ['reading', { some: { userId: 'u1', progressPct: { gt: 0, lt: 100 } } }],
    ['completed', { some: { userId: 'u1', progressPct: { gte: 100 } } }],
    ['unread', { none: { userId: 'u1', progressPct: { gt: 0 } } }],
  ]) {
    let pageCall;
    const prisma = {
      book: {
        count: makeCount(3, 1, 1),
        findMany: async (args) => {
          if (args.include) pageCall = args;
          return [];
        },
      },
      readingProgress: { findMany: async () => [] },
    };

    await createService(prisma).findAll({ page: 1, limit: 200, progress }, 'u1');
    assert.deepEqual(pageCall.where.readingProgress, expected, `progress=${progress}`);
  }
});

test('findAll search 同时匹配书名与作者，author 作为独立条件', async () => {
  let pageCall;
  const prisma = {
    book: {
      count: makeCount(3, 0, 0),
      findMany: async (args) => {
        if (args.include) pageCall = args;
        return [];
      },
    },
    readingProgress: { findMany: async () => [] },
  };

  await createService(prisma).findAll(
    { page: 1, limit: 200, search: '三体', author: '刘慈欣' },
    'u1',
  );

  assert.deepEqual(pageCall.where.OR, [
    { title: { contains: '三体' } },
    { author: { contains: '三体' } },
  ]);
  assert.deepEqual(pageCall.where.author, { contains: '刘慈欣' });
});

test('findAll fields=summary 返回精简字段，省略 description / metadata 等大字段', async () => {
  const prisma = {
    book: {
      count: makeCount(1, 0, 0),
      findMany: async (args) => {
        if (args.include) {
          return [
            rawBook('b1', {
              description: '很长的简介'.repeat(100),
              metadata: JSON.stringify({ douban: { intro: 'x'.repeat(500) } }),
            }),
          ];
        }
        return [];
      },
    },
    readingProgress: { findMany: async () => [] },
  };

  const summary = await createService(prisma).findAll(
    { page: 1, limit: 200, fields: 'summary' },
    'u1',
  );
  const item = summary.books[0];
  assert.equal(item.id, 'b1');
  assert.equal(item.title, 'Book b1');
  assert.equal(item.fileType, 'epub');
  assert.equal(item.description, undefined);
  assert.equal(item.metadata, undefined);
  assert.equal('metadata' in item, false);

  // 默认（full）仍返回完整字段
  const full = await createService(prisma).findAll({ page: 1, limit: 200 }, 'u1');
  assert.ok(full.books[0].description);
  assert.ok(full.books[0].metadata);
});

test('findAll sortBy=lastRead 按阅读时间分段拼接分页', async () => {
  const allBooks = [rawBook('b1'), rawBook('b2'), rawBook('b3')];
  const prisma = {
    book: {
      count: makeCount(3, 0, 0),
      findMany: async (args) => {
        if (args.where?.AND) {
          // 无阅读记录的书：按 createdAt 的第二段
          return [{ id: 'b3' }].slice(args.skip || 0, (args.skip || 0) + args.take);
        }
        if (args.include) {
          return allBooks.filter((b) => args.where.id.in.includes(b.id));
        }
        // 满足 where 且读过的书
        return allBooks
          .filter((b) => args.where.id.in.includes(b.id))
          .map((b) => ({ id: b.id }));
      },
    },
    readingProgress: {
      findMany: async (args) => {
        if (args.select) return [{ bookId: 'b2' }, { bookId: 'b1' }];
        return [];
      },
    },
  };

  const service = createService(prisma);
  const page1 = await service.findAll({ page: 1, limit: 2, sortBy: 'lastRead' }, 'u1');
  assert.deepEqual(page1.books.map((b) => b.id), ['b2', 'b1']);
  assert.equal(page1.total, 3);
  assert.equal(page1.totalPages, 2);

  const page2 = await service.findAll({ page: 2, limit: 2, sortBy: 'lastRead' }, 'u1');
  assert.deepEqual(page2.books.map((b) => b.id), ['b3']);
});
