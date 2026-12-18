import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';

@ApiTags('Health')
@Controller()
export class HealthController {
  @Get('health')
  @ApiOperation({ summary: 'Health check endpoint' })
  @ApiResponse({ status: 200, description: 'Service is healthy', type: String })
  check(): { status: string; timestamp: string; service: string } {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'bookdock-api',
    };
  }

  /**
   * 客户端（桌面/移动/鸿蒙）登录前「连接服务器」探测统一请求 GET /hello。
   * 该路由在 main.ts 中被排除全局 /api 前缀，直接暴露在根路径；
   * 不要删除，否则客户端只能落入 SPA 兜底并在无 web 产物时返回 500。
   */
  @Get('hello')
  @ApiOperation({ summary: 'Connectivity probe endpoint used by desktop/mobile clients' })
  @ApiResponse({ status: 200, description: 'Service is reachable', type: String })
  hello(): { status: string; timestamp: string; service: string } {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'bookdock-api',
    };
  }
}
