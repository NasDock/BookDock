'use strict';

/** 回归测试：删除书单的归属校验与级联删除入口（DELETE /api/collections/:id）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NotFoundException, ForbiddenException } = require('@nestjs/common');
const { CollectionService } = require('../dist/modules/collection/collection.service.js');

test('deleteCollection 书单不存在返回 404 且不执行删除', async () => {
  let deleted = false;
  const svc = new CollectionService({
    collection: {
      findUnique: async () => null,
      delete: async () => {
        deleted = true;
      },
    },
  });

  await assert.rejects(
    () => svc.deleteCollection('u1', 'c1'),
    (err) => err instanceof NotFoundException && err.getStatus() === 404,
  );
  assert.equal(deleted, false);
});

test('deleteCollection 非本人书单返回 403 且不执行删除', async () => {
  let deleted = false;
  const svc = new CollectionService({
    collection: {
      findUnique: async () => ({ id: 'c1', userId: 'u2' }),
      delete: async () => {
        deleted = true;
      },
    },
  });

  await assert.rejects(
    () => svc.deleteCollection('u1', 'c1'),
    (err) => err instanceof ForbiddenException && err.getStatus() === 403,
  );
  assert.equal(deleted, false);
});

test('deleteCollection 本人书单执行删除并返回成功消息', async () => {
  const deletes = [];
  const svc = new CollectionService({
    collection: {
      findUnique: async () => ({ id: 'c1', userId: 'u1' }),
      delete: async (args) => {
        deletes.push(args);
        return { id: 'c1' };
      },
    },
  });

  const result = await svc.deleteCollection('u1', 'c1');
  assert.deepEqual(deletes, [{ where: { id: 'c1' } }]);
  assert.deepEqual(result, { message: 'Collection deleted' });
});
