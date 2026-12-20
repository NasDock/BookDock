'use strict';

/**
 * 回归测试：收藏服务的幂等语义与参数校验。
 *
 * 跑法：`pnpm --filter @bookdock/server test`（pretest 会先 nest build，本文件直接加载 dist）。
 * 背景：多端收藏状态不同步/并发双击时，重复收藏、重复取消都应视为成功；
 * 同时校验 bookId 必填、书籍存在且未软删除。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BadRequestException,
  NotFoundException,
} = require('@nestjs/common');
const { FavoriteService } = require('../dist/modules/favorite/favorite.service.js');

function createService(prisma) {
  return new FavoriteService(prisma);
}

test('addFavorite 校验 bookId 必填且不查询数据库', async () => {
  let queried = false;
  const svc = createService({
    book: {
      findUnique: async () => {
        queried = true;
        return { id: 'b1', isDeleted: false };
      },
    },
    favorite: {
      upsert: async () => {
        throw new Error('should not upsert');
      },
    },
  });

  for (const bad of ['', null, undefined, 123]) {
    await assert.rejects(
      () => svc.addFavorite('u1', bad),
      (err) => err instanceof BadRequestException,
    );
  }
  assert.equal(queried, false);
});

test('addFavorite 书籍不存在或已软删除时返回 404 且不写入收藏', async () => {
  let upserts = 0;
  const prisma = {
    book: { findUnique: async () => null },
    favorite: {
      upsert: async () => {
        upserts += 1;
      },
    },
  };
  await assert.rejects(
    () => createService(prisma).addFavorite('u1', 'missing'),
    (err) => err instanceof NotFoundException,
  );

  prisma.book.findUnique = async () => ({ id: 'b2', isDeleted: true });
  await assert.rejects(
    () => createService(prisma).addFavorite('u1', 'b2'),
    (err) => err instanceof NotFoundException,
  );
  assert.equal(upserts, 0);
});

test('addFavorite 使用幂等 upsert：重复收藏不抛冲突错误', async () => {
  const calls = [];
  const prisma = {
    book: { findUnique: async () => ({ id: 'b1', isDeleted: false }) },
    favorite: {
      upsert: async (args) => {
        calls.push(args);
        // 无论新建还是已存在，Prisma upsert 都不会抛唯一键冲突
      },
    },
  };
  const svc = createService(prisma);

  assert.deepEqual(await svc.addFavorite('u1', 'b1'), {
    message: 'Added to favorites',
  });
  assert.deepEqual(await svc.addFavorite('u1', 'b1'), {
    message: 'Added to favorites',
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    where: { userId_bookId: { userId: 'u1', bookId: 'b1' } },
    update: {},
    create: { userId: 'u1', bookId: 'b1' },
  });
  assert.deepEqual(calls[1], calls[0]);
});

test('removeFavorite 使用 deleteMany 幂等删除，未收藏时也返回成功', async () => {
  const calls = [];
  const svc = createService({
    favorite: {
      deleteMany: async (args) => {
        calls.push(args);
        return { count: 0 };
      },
      delete: async () => {
        throw new Error('should not call delete() which throws P2025');
      },
    },
  });

  assert.deepEqual(await svc.removeFavorite('u1', 'b1'), {
    message: 'Removed from favorites',
  });
  assert.deepEqual(await svc.removeFavorite('u1', 'b1'), {
    message: 'Removed from favorites',
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { where: { userId: 'u1', bookId: 'b1' } });
});

test('checkFavorite 根据记录是否存在返回 isFavorite', async () => {
  const prisma = {
    favorite: {
      findUnique: async ({ where }) => {
        assert.deepEqual(where, {
          userId_bookId: { userId: 'u1', bookId: 'b1' },
        });
        return null;
      },
    },
  };
  const svc = createService(prisma);
  assert.deepEqual(await svc.checkFavorite('u1', 'b1'), { isFavorite: false });

  prisma.favorite.findUnique = async () => ({ userId: 'u1', bookId: 'b1' });
  assert.deepEqual(await svc.checkFavorite('u1', 'b1'), { isFavorite: true });
});

test('getFavorites 将 BigInt fileSize 转为 number，保留 undefined 语义', async () => {
  const svc = createService({
    favorite: {
      findMany: async ({ where }) => {
        assert.deepEqual(where, { userId: 'u1' });
        return [
          {
            book: {
              id: 'b1',
              title: '书一',
              author: '作者',
              coverUrl: '/covers/1.jpg',
              format: 'epub',
              fileSize: 2048n,
              readingProgress: 0.5,
            },
          },
          {
            book: {
              id: 'b2',
              title: '书二',
              author: '作者',
              coverUrl: null,
              format: 'txt',
              fileSize: null,
              readingProgress: null,
            },
          },
        ];
      },
    },
  });

  const list = await svc.getFavorites('u1');
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'b1');
  assert.equal(list[0].fileSize, 2048);
  assert.equal(typeof list[0].fileSize, 'number');
  assert.equal(list[1].fileSize, undefined);
});
