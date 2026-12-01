import {
  IsString,
  IsOptional,
  IsEnum,
  IsInt,
  Min,
  Max,
  IsBoolean,
  IsArray,
  IsUUID,
  IsUrl,
  MinLength,
  MaxLength,
  IsDateString,
  IsIn,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { UserRole } from '../../../common/types/prisma-compat';

export class UserQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 20;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsEnum(UserRole)
  @IsOptional()
  role?: UserRole;
}

export class CreateUserDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(50)
  username: string;

  @ApiProperty()
  @IsString()
  @MinLength(6)
  password: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  displayName?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsEnum(UserRole)
  @IsOptional()
  role?: UserRole = 'user';
}

export class UpdateUserDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  displayName?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  avatarUrl?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsEnum(UserRole)
  @IsOptional()
  role?: UserRole;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  preferences?: string; // JSON string

  @ApiPropertyOptional({
    enum: ['free', 'year', 'lifetime'],
    description: 'VIP 会员等级（free=免费用户 / year=年费会员 / lifetime=永久会员）',
  })
  @IsString()
  @IsIn(['free', 'year', 'lifetime'])
  @IsOptional()
  vipLevel?: string;

  @ApiPropertyOptional({
    description: 'VIP 到期时间（ISO 字符串），null = 永久有效；仅 vipLevel=year 时需要',
  })
  @IsString()
  @IsOptional()
  vipExpiredAt?: string | null;
}

export class AdminUserResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  username: string;

  @ApiPropertyOptional()
  displayName?: string;

  @ApiProperty({ enum: UserRole })
  role: UserRole;

  @ApiPropertyOptional()
  avatarUrl?: string;

  @ApiProperty()
  isActive: boolean;

  @ApiPropertyOptional()
  lastLoginAt?: Date;

  @ApiProperty()
  createdAt: Date;

  @ApiPropertyOptional({ enum: ['free', 'year', 'lifetime'] })
  vipLevel?: string;

  @ApiPropertyOptional({ description: 'null = 永久有效' })
  vipExpiredAt?: Date | null;

  @ApiProperty()
  _count?: {
    collections: number;
    readingProgress: number;
    bookmarks: number;
  };
}

// ── Data Source Management ────────────────────────────────────────────────────

export class DataSourceTypeDto {
  @ApiProperty({ enum: ['webdav', 'smb', 'local', 'url'] })
  type: 'webdav' | 'smb' | 'local' | 'url';
}

export class CreateDataSourceDto {
  @ApiProperty({ example: 'My NAS Library' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiProperty({ enum: ['webdav', 'smb', 'local', 'url'] })
  @IsEnum(['webdav', 'smb', 'local', 'url'])
  type: 'webdav' | 'smb' | 'local' | 'url';

  @ApiPropertyOptional({ example: 'https://nas.example.com/dav' })
  @IsString()
  @IsOptional()
  url?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  host?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  share?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  username?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  password?: string;

  @ApiPropertyOptional({ description: 'Local path on server' })
  @IsString()
  @IsOptional()
  localPath?: string;

  @ApiPropertyOptional({ example: '/ebooks' })
  @IsString()
  @IsOptional()
  basePath?: string;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  autoScan?: boolean;

  @ApiPropertyOptional({ default: 300 })
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @IsOptional()
  scanIntervalSecs?: number;

  @ApiPropertyOptional()
  @IsArray()
  @IsOptional()
  formats?: string[]; // ['epub', 'pdf', 'mobi']

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isEnabled?: boolean;
}

export class DataSourceResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  type: string;

  @ApiPropertyOptional()
  url?: string;

  @ApiPropertyOptional()
  host?: string;

  @ApiPropertyOptional()
  share?: string;

  @ApiPropertyOptional()
  basePath?: string;

  @ApiProperty()
  autoScan: boolean;

  @ApiProperty()
  scanIntervalSecs: number;

  @ApiProperty()
  isEnabled: boolean;

  @ApiProperty()
  lastSyncAt?: Date;

  @ApiProperty()
  createdAt: Date;
}

// ── Sync Jobs ────────────────────────────────────────────────────────────────

export class TriggerSyncDto {
  @ApiPropertyOptional()
  @IsUUID()
  @IsOptional()
  dataSourceId?: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  forceReindex?: boolean;
}

export class SyncJobResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  dataSourceId?: string;

  @ApiProperty()
  status: string;

  @ApiProperty()
  createdAt: Date;

  @ApiPropertyOptional()
  completedAt?: Date;

  @ApiProperty()
  stats?: {
    booksAdded: number;
    booksUpdated: number;
    booksRemoved: number;
    errors: number;
  };
}

// ── System Stats ──────────────────────────────────────────────────────────────

export class SystemStatsDto {
  @ApiProperty()
  totalUsers: number;

  @ApiProperty()
  activeUsers: number;

  @ApiProperty()
  totalBooks: number;

  @ApiProperty()
  totalCollections: number;

  @ApiProperty()
  totalReadingProgress: number;

  @ApiProperty()
  totalTtsJobs: number;

  @ApiProperty()
  storageUsed: {
    ebooks: bigint;
    audio: bigint;
  };

  @ApiProperty()
  queueStats: {
    pending: number;
    active: number;
    completed: number;
    failed: number;
  };
}
