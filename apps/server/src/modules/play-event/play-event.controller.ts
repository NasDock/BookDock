import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PlayEventService } from './play-event.service';

@ApiTags('Play Events')
@Controller('play-events')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PlayEventController {
  constructor(private readonly playEventService: PlayEventService) {}

  @Post('batch')
  @ApiOperation({ summary: '批量上报阅读/听书播放段事件（幂等）' })
  async batch(
    @Body() body: unknown,
    @CurrentUser('sub') userId: string,
  ) {
    return this.playEventService.ingestBatch(userId, body);
  }

  @Get('stats')
  @ApiOperation({ summary: '埋点自检统计（按天/客户端/设备）' })
  async stats(
    @CurrentUser('sub') userId: string,
    @Query('days') days?: string,
  ) {
    return this.playEventService.getStats(userId, days);
  }
}
