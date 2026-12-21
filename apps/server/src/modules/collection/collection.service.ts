import { Injectable, Inject, NotFoundException, ForbiddenException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PRISMA_CLIENT } from '../../config/database.module';

function normalizeBookIds(bookIds: unknown): string[] {
  if (!Array.isArray(bookIds)) return [];
  return Array.from(
    new Set(bookIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  );
}

@Injectable()
export class CollectionService {
  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
  ) {}

  private async getOwnedCollection(userId: string, id: string) {
    const collection = await this.prisma.collection.findUnique({ where: { id } });
    if (!collection) throw new NotFoundException('Collection not found');
    if (collection.userId !== userId) throw new ForbiddenException('Access denied');
    return collection;
  }

  async getCollections(userId: string) {
    const collections = await this.prisma.collection.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { items: true } },
        items: { select: { bookId: true }, orderBy: { addedAt: 'desc' } },
      },
    });
    return collections.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      coverUrl: c.coverUrl,
      bookCount: c._count.items,
      // 供「添加到书单」弹层显示已加入状态，避免重复添加撞 409
      bookIds: ((c as any).items ?? []).map((item: any) => item.bookId).filter(Boolean),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  }

  async getCollection(userId: string, id: string) {
    const collection = await this.prisma.collection.findUnique({
      where: { id },
      include: {
        items: {
          // 手动排序（sortOrder）优先；未手动排序过的书 sortOrder 均为 0，按最近添加倒序
          orderBy: [{ sortOrder: 'asc' }, { addedAt: 'desc' }],
          include: {
            book: {
              select: {
                id: true,
                title: true,
                author: true,
                coverUrl: true,
                format: true,
                fileSize: true,
                readingProgress: true,
              },
            },
          },
        },
      },
    });
    if (!collection) throw new NotFoundException('Collection not found');
    if (collection.userId !== userId) throw new ForbiddenException('Access denied');
    const books = (collection as any).items.map((item: any) => ({
      ...item.book,
      addedAt: item.addedAt,
      sortOrder: item.sortOrder,
      fileSize: item.book.fileSize ? Number(item.book.fileSize) : undefined,
      readingProgress: item.book.readingProgress?.map((rp: any) => ({
        ...rp,
        timeSpentSecs: rp.timeSpentSecs ? Number(rp.timeSpentSecs) : undefined,
      })),
    }));
    return {
      id: collection.id,
      userId: collection.userId,
      name: collection.name,
      description: collection.description,
      coverUrl: collection.coverUrl,
      isPublic: collection.isPublic,
      sortOrder: collection.sortOrder,
      createdAt: collection.createdAt,
      updatedAt: collection.updatedAt,
      books,
    };
  }

  async createCollection(userId: string, dto: { name: string; description?: string }) {
    const name = dto.name?.trim();
    if (!name) throw new BadRequestException('书单名称不能为空');

    const existing = await this.prisma.collection.findFirst({
      where: { userId, name },
      select: { id: true },
    });
    if (existing) throw new ConflictException('已存在同名书单，请换一个名称');

    const collection = await this.prisma.collection.create({
      data: {
        userId,
        name,
        description: dto.description,
      },
    });
    return collection;
  }

  async updateCollection(userId: string, id: string, dto: { name?: string; description?: string }) {
    const collection = await this.prisma.collection.findUnique({ where: { id } });
    if (!collection) throw new NotFoundException('Collection not found');
    if (collection.userId !== userId) throw new ForbiddenException('Access denied');

    const data: { name?: string; description?: string } = {};
    if (dto.name !== undefined) {
      const name = dto.name?.trim();
      if (!name) throw new BadRequestException('书单名称不能为空');
      if (name !== collection.name) {
        const existing = await this.prisma.collection.findFirst({
          where: { userId, name, NOT: { id } },
          select: { id: true },
        });
        if (existing) throw new ConflictException('已存在同名书单，请换一个名称');
      }
      data.name = name;
    }
    if (dto.description !== undefined) {
      data.description = dto.description;
    }

    if (Object.keys(data).length === 0) return collection;
    const updated = await this.prisma.collection.update({
      where: { id },
      data,
    });
    return updated;
  }

  async deleteCollection(userId: string, id: string) {
    const collection = await this.prisma.collection.findUnique({ where: { id } });
    if (!collection) throw new NotFoundException('Collection not found');
    if (collection.userId !== userId) throw new ForbiddenException('Access denied');
    await this.prisma.collection.delete({ where: { id } });
    return { message: 'Collection deleted' };
  }

  async addBook(userId: string, collectionId: string, bookId: string) {
    if (!bookId) throw new BadRequestException('缺少书籍 ID');
    await this.getOwnedCollection(userId, collectionId);
    const existing = await this.prisma.collectionItem.findUnique({
      where: { collectionId_bookId: { collectionId, bookId } },
    });
    if (existing) throw new ConflictException('书籍已在该书单中');
    await this.prisma.collectionItem.create({
      data: { collectionId, bookId },
    });
    return { message: 'Book added to collection' };
  }

  async removeBook(userId: string, collectionId: string, bookId: string) {
    await this.getOwnedCollection(userId, collectionId);
    // deleteMany 保证幂等：条目不存在时不抛 500
    const result = await this.prisma.collectionItem.deleteMany({
      where: { collectionId, bookId },
    });
    return { message: 'Book removed from collection', removed: result.count };
  }

  /** 批量添加书籍到书单；已存在的自动跳过 */
  async addBooks(userId: string, collectionId: string, rawBookIds: unknown) {
    const bookIds = normalizeBookIds(rawBookIds);
    if (bookIds.length === 0) throw new BadRequestException('请选择要添加的书籍');
    await this.getOwnedCollection(userId, collectionId);

    const existing = await this.prisma.collectionItem.findMany({
      where: { collectionId, bookId: { in: bookIds } },
      select: { bookId: true },
    });
    const existingIds = new Set(existing.map((item) => item.bookId));
    const toAdd = bookIds.filter((bookId) => !existingIds.has(bookId));
    if (toAdd.length > 0) {
      await this.prisma.$transaction(
        toAdd.map((bookId) =>
          this.prisma.collectionItem.create({ data: { collectionId, bookId } }),
        ),
      );
    }
    return {
      message: 'Books added to collection',
      added: toAdd.length,
      skipped: bookIds.length - toAdd.length,
    };
  }

  /** 批量从书单移出书籍（幂等） */
  async removeBooks(userId: string, collectionId: string, rawBookIds: unknown) {
    const bookIds = normalizeBookIds(rawBookIds);
    if (bookIds.length === 0) throw new BadRequestException('请选择要移出的书籍');
    await this.getOwnedCollection(userId, collectionId);

    const result = await this.prisma.collectionItem.deleteMany({
      where: { collectionId, bookId: { in: bookIds } },
    });
    return { message: 'Books removed from collection', removed: result.count };
  }

  /** 将若干本书从源书单移动到目标书单（目标中已存在的自动跳过，不重复） */
  async moveBooks(
    userId: string,
    sourceCollectionId: string,
    targetCollectionId: string,
    rawBookIds: unknown,
  ) {
    const bookIds = normalizeBookIds(rawBookIds);
    if (bookIds.length === 0) throw new BadRequestException('请选择要移动的书籍');
    if (!targetCollectionId) throw new BadRequestException('缺少目标书单');
    if (targetCollectionId === sourceCollectionId) {
      throw new BadRequestException('目标书单不能与原书单相同');
    }
    await this.getOwnedCollection(userId, sourceCollectionId);
    await this.getOwnedCollection(userId, targetCollectionId);

    const sourceItems = await this.prisma.collectionItem.findMany({
      where: { collectionId: sourceCollectionId, bookId: { in: bookIds } },
      select: { bookId: true },
    });
    const moving = sourceItems.map((item) => item.bookId).filter(Boolean) as string[];
    if (moving.length === 0) {
      return { message: 'Books moved', moved: 0, added: 0, skippedInTarget: 0 };
    }

    const targetItems = await this.prisma.collectionItem.findMany({
      where: { collectionId: targetCollectionId, bookId: { in: moving } },
      select: { bookId: true },
    });
    const targetIds = new Set(targetItems.map((item) => item.bookId));
    const toAdd = moving.filter((bookId) => !targetIds.has(bookId));

    await this.prisma.$transaction([
      ...toAdd.map((bookId) =>
        this.prisma.collectionItem.create({
          data: { collectionId: targetCollectionId, bookId },
        }),
      ),
      this.prisma.collectionItem.deleteMany({
        where: { collectionId: sourceCollectionId, bookId: { in: moving } },
      }),
    ]);

    return {
      message: 'Books moved',
      moved: moving.length,
      added: toAdd.length,
      skippedInTarget: moving.length - toAdd.length,
    };
  }

  /** 保存书单内书籍的手动顺序（sortOrder 按 bookIds 下标从 0 递增） */
  async reorderBooks(userId: string, collectionId: string, rawBookIds: unknown) {
    const bookIds = normalizeBookIds(rawBookIds);
    if (bookIds.length === 0) throw new BadRequestException('排序列表不能为空');
    await this.getOwnedCollection(userId, collectionId);

    const items = await this.prisma.collectionItem.findMany({
      where: { collectionId },
      select: { bookId: true },
      orderBy: [{ sortOrder: 'asc' }, { addedAt: 'desc' }],
    });
    const existingIds = items.map((item) => item.bookId).filter(Boolean) as string[];
    const existingSet = new Set(existingIds);
    const unknown = bookIds.filter((bookId) => !existingSet.has(bookId));
    if (unknown.length > 0) throw new BadRequestException('包含不在书单中的书籍');

    const requestedSet = new Set(bookIds);
    const ordered = [...bookIds, ...existingIds.filter((bookId) => !requestedSet.has(bookId))];

    await this.prisma.$transaction(
      ordered.map((bookId, index) =>
        this.prisma.collectionItem.update({
          where: { collectionId_bookId: { collectionId, bookId } },
          data: { sortOrder: index },
        }),
      ),
    );
    return { message: 'Collection reordered', total: ordered.length };
  }
}
