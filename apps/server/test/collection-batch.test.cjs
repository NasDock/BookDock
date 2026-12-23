'use strict';

/**
 * 回归测试：书单批量操作（返回 bookIds、批量添加/移除/移动、手动排序、幂等移除、重名校验）。
 * 对应接口：GET /api/collections、POST /api/collections/:id/books/batch、
 * POST /api/collections/:id/books/batch-remove、POST /api/collections/:id/books/move、
 * PUT /api/collections/:id/books/order、PUT /api/collections/:id。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} = require('@nestjs/common');
const { CollectionService } = require('../dist/modules/collection/collection.service.js');

const owned = (id, userId = 'u1') => ({ id, userId, name: '书单', description: null });

test('getCollections 返回每单的 bookIds 供添加弹层显示已加入状态', async () => {
  const svc = new CollectionService({
    collection: {
      findMany: async () => [
        {
          id: 'c1',
          name: '待读',
          description: null,
          coverUrl: null,
          _count: { items: 2 },
          items: [{ bookId: 'b1' }, { bookId: 'b2' }],
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
    },
  });

  const result = await svc.getCollections('u1');
  assert.equal(result.length, 1);
  assert.equal(result[0].bookCount, 2);
  assert.deepEqual(result[0].bookIds, ['b1', 'b2']);
});

test('addBooks 去重并跳过已存在的书籍，空列表返回 400', async () => {
  const created = [];
  const svc = new CollectionService({
    collection: { findUnique: async () => owned('c1') },
    collectionItem: {
      findMany: async () => [{ bookId: 'b2' }],
      create: async ({ data }) => {
        created.push(data);
        return data;
      },
    },
    $transaction: async (ops) => Promise.all(ops),
  });

  const res = await svc.addBooks('u1', 'c1', ['b1', 'b2', 'b1', '  ']);
  assert.deepEqual(created, [{ collectionId: 'c1', bookId: 'b1' }]);
  assert.equal(res.added, 1);
  assert.equal(res.skipped, 1);

  await assert.rejects(
    () => svc.addBooks('u1', 'c1', []),
    (err) => err instanceof BadRequestException,
  );
});

test('addBooks 非本人书单返回 403 且不写入', async () => {
  let writes = 0;
  const svc = new CollectionService({
    collection: { findUnique: async () => owned('c1', 'u2') },
    collectionItem: {
      findMany: async () => [],
      create: async () => {
        writes += 1;
      },
    },
    $transaction: async (ops) => Promise.all(ops),
  });

  await assert.rejects(
    () => svc.addBooks('u1', 'c1', ['b1']),
    (err) => err instanceof ForbiddenException,
  );
  assert.equal(writes, 0);
});

test('removeBook / removeBooks 使用 deleteMany 保持幂等', async () => {
  const calls = [];
  const svc = new CollectionService({
    collection: { findUnique: async () => owned('c1') },
    collectionItem: {
      deleteMany: async ({ where }) => {
        calls.push(where);
        return { count: 0 };
      },
    },
  });

  const single = await svc.removeBook('u1', 'c1', 'b1');
  assert.equal(single.removed, 0);
  const batch = await svc.removeBooks('u1', 'c1', ['b1', 'b2', 'b2']);
  assert.equal(batch.removed, 0);
  assert.deepEqual(calls, [
    { collectionId: 'c1', bookId: 'b1' },
    { collectionId: 'c1', bookId: { in: ['b1', 'b2'] } },
  ]);

  await assert.rejects(
    () => svc.removeBooks('u1', 'c1', []),
    (err) => err instanceof BadRequestException,
  );
});

test('moveBooks 把源书单书籍移入目标书单，目标已有书不重复插入', async () => {
  const created = [];
  const removed = [];
  const svc = new CollectionService({
    collection: { findUnique: async ({ where }) => owned(where.id) },
    collectionItem: {
      findMany: async ({ where }) => {
        if (where.collectionId === 'src') {
          assert.deepEqual(where.bookId, { in: ['b1', 'b2', 'b3'] });
          return [{ bookId: 'b1' }, { bookId: 'b2' }];
        }
        assert.equal(where.collectionId, 'dst');
        return [{ bookId: 'b2' }];
      },
      create: async ({ data }) => {
        created.push(data);
        return data;
      },
      deleteMany: async ({ where }) => {
        removed.push(where);
        return { count: 2 };
      },
    },
    $transaction: async (ops) => Promise.all(ops),
  });

  const res = await svc.moveBooks('u1', 'src', 'dst', ['b1', 'b2', 'b3']);
  assert.equal(res.moved, 2);
  assert.equal(res.added, 1);
  assert.equal(res.skippedInTarget, 1);
  assert.deepEqual(created, [{ collectionId: 'dst', bookId: 'b1' }]);
  assert.deepEqual(removed, [{ collectionId: 'src', bookId: { in: ['b1', 'b2'] } }]);

  await assert.rejects(
    () => svc.moveBooks('u1', 'src', 'src', ['b1']),
    (err) => err instanceof BadRequestException,
  );
});

test('reorderBooks 按传入顺序写入 sortOrder，拒绝不在书单中的书', async () => {
  const updates = [];
  const svc = new CollectionService({
    collection: { findUnique: async () => owned('c1') },
    collectionItem: {
      findMany: async () => [{ bookId: 'b1' }, { bookId: 'b2' }, { bookId: 'b3' }],
      update: async ({ where, data }) => {
        updates.push({ where, data });
        return data;
      },
    },
    $transaction: async (ops) => Promise.all(ops),
  });

  const res = await svc.reorderBooks('u1', 'c1', ['b3', 'b1']);
  assert.equal(res.total, 3);
  assert.deepEqual(
    updates.map((u) => [u.where.collectionId_bookId.bookId, u.data.sortOrder]),
    [
      ['b3', 0],
      ['b1', 1],
      ['b2', 2],
    ],
  );

  updates.length = 0;
  await assert.rejects(
    () => svc.reorderBooks('u1', 'c1', ['b1', 'unknown']),
    (err) => err instanceof BadRequestException,
  );
  assert.equal(updates.length, 0);
});

test('updateCollection 重命名去空格并拦截同名书单', async () => {
  const updates = [];
  const svc = new CollectionService({
    collection: {
      findUnique: async () => ({ ...owned('c1'), name: '旧名' }),
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { userId: 'u1', name: where.name, NOT: { id: 'c1' } });
        return where.name === '已有' ? { id: 'c2' } : null;
      },
      update: async ({ where, data }) => {
        updates.push({ where, data });
        return { id: where.id, ...data };
      },
    },
  });

  await assert.rejects(
    () => svc.updateCollection('u1', 'c1', { name: '已有' }),
    (err) => err instanceof ConflictException,
  );
  assert.equal(updates.length, 0);

  const renamed = await svc.updateCollection('u1', 'c1', { name: '  新名  ', description: '简介' });
  assert.deepEqual(updates, [{ where: { id: 'c1' }, data: { name: '新名', description: '简介' } }]);
  assert.equal(renamed.name, '新名');
});
