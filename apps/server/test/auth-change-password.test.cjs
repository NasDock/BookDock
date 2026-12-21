'use strict';

/** 回归测试：修改密码 PUT /api/auth/password 的业务逻辑。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {
  BadRequestException,
  UnauthorizedException,
} = require('@nestjs/common');
const { AuthService } = require('../dist/modules/auth/auth.service.js');

function createService(user, updates) {
  const prisma = {
    user: {
      findUnique: async ({ where }) => (user && where.id === user.id ? user : null),
      update: async (args) => {
        updates.push(args);
        return user;
      },
    },
  };
  return new AuthService(prisma, {}, { get: () => undefined });
}

test('changePassword 当前密码正确时更新为新密码哈希', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  const user = { id: 'u1', username: 'alice', passwordHash: oldHash };
  const updates = [];
  const svc = createService(user, updates);

  const result = await svc.changePassword('u1', {
    currentPassword: 'old-password',
    newPassword: 'new-password',
  });

  assert.equal(result.message, '密码修改成功');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].where.id, 'u1');
  const newHash = updates[0].data.passwordHash;
  assert.notEqual(newHash, oldHash);
  assert.equal(await bcrypt.compare('new-password', newHash), true);
  assert.equal(await bcrypt.compare('old-password', newHash), false);
});

test('changePassword 当前密码错误返回 400 且不更新', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  const user = { id: 'u1', username: 'alice', passwordHash: oldHash };
  const updates = [];
  const svc = createService(user, updates);

  await assert.rejects(
    () =>
      svc.changePassword('u1', {
        currentPassword: 'wrong-password',
        newPassword: 'new-password',
      }),
    (err) => err instanceof BadRequestException && err.getStatus() === 400,
  );
  assert.equal(updates.length, 0);
});

test('changePassword 新旧密码相同返回 400 且不更新', async () => {
  const oldHash = await bcrypt.hash('old-password', 4);
  const user = { id: 'u1', username: 'alice', passwordHash: oldHash };
  const updates = [];
  const svc = createService(user, updates);

  await assert.rejects(
    () =>
      svc.changePassword('u1', {
        currentPassword: 'old-password',
        newPassword: 'old-password',
      }),
    (err) => err instanceof BadRequestException && err.getStatus() === 400,
  );
  assert.equal(updates.length, 0);
});

test('changePassword 用户不存在返回 401 且不更新', async () => {
  const updates = [];
  const svc = createService(null, updates);

  await assert.rejects(
    () =>
      svc.changePassword('missing', {
        currentPassword: 'old-password',
        newPassword: 'new-password',
      }),
    (err) => err instanceof UnauthorizedException && err.getStatus() === 401,
  );
  assert.equal(updates.length, 0);
});
