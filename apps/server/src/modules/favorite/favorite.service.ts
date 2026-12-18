import { Injectable, Inject, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PRISMA_CLIENT } from '../../config/database.module';

@Injectable()
export class FavoriteService {
  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient,
  ) {}

  async getFavorites(userId: string) {
    const favorites = await this.prisma.favorite.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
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
    });
    return favorites.map((f) => ({
      ...f.book,
      fileSize: f.book.fileSize ? Number(f.book.fileSize) : undefined,
    }));
  }

  async checkFavorite(userId: string, bookId: string) {
    const favorite = await this.prisma.favorite.findUnique({
      where: { userId_bookId: { userId, bookId } },
    });
    return { isFavorite: !!favorite };
  }

  async addFavorite(userId: string, bookId: string) {
    if (!bookId || typeof bookId !== 'string') {
      throw new BadRequestException('bookId is required');
    }
    const book = await this.prisma.book.findUnique({ where: { id: bookId } });
    if (!book || book.isDeleted) throw new NotFoundException('Book not found');
    // 幂等：重复收藏（含多端状态不同步、并发双击）视为成功
    await this.prisma.favorite.upsert({
      where: { userId_bookId: { userId, bookId } },
      update: {},
      create: { userId, bookId },
    });
    return { message: 'Added to favorites' };
  }

  async removeFavorite(userId: string, bookId: string) {
    // 幂等：未收藏时取消收藏同样视为成功，避免 500
    await this.prisma.favorite.deleteMany({
      where: { userId, bookId },
    });
    return { message: 'Removed from favorites' };
  }
}
