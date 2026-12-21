'use strict';

/** 回归测试：新建书单去除首尾空格、拒绝空名称和同名书单。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { BadRequestException, ConflictException } = require('@nestjs/common');
const { CollectionService } = require('../dist/modules/collection/collection.service.js');

test('createCollection 校验名称并去除首尾空格', async () => {
  let queried = false;
  let created = null;
  const svc = new CollectionService({
    collection: {
      findFirst: async () => {
        queried = true;
        return null;
      },
      create: async ({ data }) => {
        created = data;
        return { id: 'c1', ...data };
      },
    },
  });

  for (const name of ['', '   ', undefined]) {
    await assert.rejects(
      () => svc.createCollection('u1', { name }),
      (err) => err instanceof BadRequestException,
    );
  }
  assert.equal(queried, false);
  assert.equal(created, null);

  const result = await svc.createCollection('u1', { name: '  我的书单  ', description: '说明' });
  assert.deepEqual(created, { userId: 'u1', name: '我的书单', description: '说明' });
  assert.equal(result.id, 'c1');
});

test('createCollection 同名书单返回 409 且不再创建', async () => {
  let creates = 0;
  const svc = new CollectionService({
    collection: {
      findFirst: async ({ where }) => {
        assert.deepEqual(where, { userId: 'u1', name: '我的书单' });
        return { id: 'existing' };
      },
      create: async () => {
        creates += 1;
      },
    },
  });

  await assert.rejects(
    () => svc.createCollection('u1', { name: ' 我的书单 ' }),
    (err) => err instanceof ConflictException && err.getStatus() === 409,
  );
  assert.equal(creates, 0);
});

test('createCollection 不同用户可以使用相同书单名称', async () => {
  const creates = [];
  const svc = new CollectionService({
    collection: {
      findFirst: async ({ where }) => creates.find((item) =>
        item.userId === where.userId && item.name === where.name),
      create: async ({ data }) => {
        creates.push(data);
        return { id: `c${creates.length}`, ...data };
      },
    },
  });

  await svc.createCollection('u1', { name: '我的书单' });
  await svc.createCollection('u2', { name: '我的书单' });
  assert.equal(creates.length, 2);
  assert.deepEqual(creates.map((item) => item.userId), ['u1', 'u2']);
});
