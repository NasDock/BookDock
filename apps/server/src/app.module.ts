import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { AppConfig } from './config/app.config';
import { DatabaseModule } from './config/database.module';
import { AdminModule } from './modules/admin/admin.module';
import { AnnualReportModule } from './modules/annual-report/annual-report.module';
import { ApiKeyModule } from './modules/api-key/api-key.module';
import { AuthModule } from './modules/auth/auth.module';
import { AuthorModule } from './modules/author/author.module';
import { BookMetadataModule } from './modules/book-metadata/book-metadata.module';
import { BookmarkModule } from './modules/bookmark/bookmark.module';
import { BooksModule } from './modules/books/books.module';
import { CollectionModule } from './modules/collection/collection.module';
import { FavoriteModule } from './modules/favorite/favorite.module';
import { MembershipModule } from './modules/membership/membership.module';
import { PlayEventModule } from './modules/play-event/play-event.module';
import { ReadingProgressModule } from './modules/reading-progress/reading-progress.module';
import { RecommendationModule } from './modules/recommendation/recommendation.module';
import { SourceModule } from './modules/source/source.module';
import { BookLastReadModule } from './modules/tts/book-last-read.module';
import { TtsProgressModule } from './modules/tts/tts-progress.module';
import { TtsModule } from './modules/tts/tts.module';
import { VipModule } from './modules/vip/vip.module';

import { HealthController } from './health.controller';
import { ApiTokenGuard } from './common/guards/api-token.guard';


@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      load: [AppConfig],
    }),
    // 全局 ApiTokenGuard 需要用 JwtService 校验常规登录 token
    JwtModule.register({}),
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'web'),
      exclude: ['/api/(.*)', '/health', '/hello', '/covers/(.*)'],
    }),
    DatabaseModule,
    ApiKeyModule,
    AuthModule,
    BooksModule,
    BookMetadataModule,
    ReadingProgressModule,
    TtsModule,
    TtsProgressModule,
    BookLastReadModule,
    AdminModule,
    MembershipModule,
    VipModule,
    SourceModule,
    BookmarkModule,
    CollectionModule,
    FavoriteModule,
    RecommendationModule,
    AuthorModule,
    PlayEventModule,
    AnnualReportModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ApiTokenGuard,
    },
  ],
})
export class AppModule {}
