import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AnnualReportService } from './annual-report.service';

@ApiTags('Annual Report')
@Controller('annual-report')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class AnnualReportController {
  constructor(private readonly annualReportService: AnnualReportService) {}

  @Get(':year')
  @ApiOperation({ summary: '获取指定年份的年度阅读/听书报告' })
  async getReport(
    @CurrentUser('sub') userId: string,
    @Param('year') year: string,
    @Query('tzOffset') tzOffset?: string,
    @Query('excludeDeviceNames') excludeDeviceNames?: string,
    @Query('topLimit') topLimit?: string,
  ) {
    return this.annualReportService.getAnnualReport(
      userId,
      year,
      tzOffset,
      excludeDeviceNames,
      topLimit,
    );
  }
}
