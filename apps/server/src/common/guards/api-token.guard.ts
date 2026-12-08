import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { ApiKeyService, API_TOKEN_PREFIX } from '../../modules/api-key/api-key.service';

/**
 * 用户信息 / 账号类接口：API Token 一律禁止访问。
 * 必须继续用 JWT。
 *
 * 注意：这里只列"账号身份"范畴。书签/收藏/阅读进度等个人内容
 * 接口虽带用户数据，但 API Token 注入的是 token 所属用户的 sub，
 * 天然只能读到该用户自己的数据，因此按需求"别的信息都要可以访问"放行。
 */
const TOKEN_RESTRICTED_PREFIXES = [
  '/api/auth',     // 登录、注册、刷新、/me
  '/api/admin',    // 后台用户管理
  '/api/api-keys', // token 自身管理
];
const TOKEN_RESTRICTED_EXACT = [
  '/api/vip/profile', // VIP 身份资料
];

/**
 * 无需 token 即可访问的白名单。
 * 只包含健康检查（check）以及"获取 token 本身所必须"的登录/注册/支付回调入口。
 * 其他所有 /api/* 接口默认必须携带 token。
 */
const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/docs',
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/send-sms',
  '/api/auth/login/phone',
  '/api/auth/register/phone',
  '/api/vip/send-code',
  '/api/vip/login',
  '/api/vip/callback',
]);

/**
 * 控制器内部用自己的 tokenStore 校验 token 的接口。
 * 全局 guard 只保证"带 token"，具体有效性由 handler 判断。
 */
const CUSTOM_AUTH_PATHS = new Set([
  '/api/vip/profile',
  '/api/vip/create-order',
]);

function normalizePath(request: Request): string {
  const pathname = (request.originalUrl || request.url || '').split('?')[0];
  const trimmed = pathname.replace(/\/+$/, '') || '/';
  // 反向代理可能把服务挂在子路径下（如 /bookdock/api/auth/login）。
  // 统一截掉 /api 之前的前缀再做白名单匹配，避免登录/注册等公开接口被误判为 401。
  const apiIndex = trimmed.indexOf('/api/');
  if (apiIndex > 0) {
    return trimmed.slice(apiIndex);
  }
  return trimmed;
}

function isRestrictedPath(pathname: string): boolean {
  if (TOKEN_RESTRICTED_EXACT.includes(pathname)) return true;
  return TOKEN_RESTRICTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/api/docs/');
}

function extractToken(request: Request): string | undefined {
  const authHeader = request.headers.authorization;
  if (authHeader) {
    const [type, token] = authHeader.split(' ');
    if (type === 'Bearer' && token) return token;
  }
  const queryToken = request.query?.token;
  if (typeof queryToken === 'string' && queryToken) return queryToken;
  const apiKeyHeader = request.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader) return apiKeyHeader;
  return undefined;
}

/**
 * 全局 guard：默认所有 /api/* 业务接口都需要鉴权。
 * - bd_ 前缀：远程访问 API Token，走 ApiKeyService 校验；账号类接口禁止访问。
 * - 其他 token：常规登录 JWT，走 JwtService 校验。
 * - 无 token：除 PUBLIC_PATHS 白名单（登录/注册/短信/支付回调等）外，一律 401。
 * - 非 /api/* 路径（静态资源、封面、音频）与 CORS 预检不拦截。
 * - 路径匹配对反向代理子路径（如 /bookdock/api/...）做了归一化，白名单始终生效。
 */
@Injectable()
export class ApiTokenGuard implements CanActivate {
  constructor(
    private readonly apiKeyService: ApiKeyService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();

    // CORS 预检请求一律放行，避免预检被 401 导致浏览器登录请求发不出去。
    if (request.method === 'OPTIONS') {
      return true;
    }

    const pathname = normalizePath(request);

    // 只约束 /api/* 业务接口；静态资源、封面、音频等非 API 路径不拦截，
    // 避免把登录页等公开资源也挡在 401 之外。
    if (!pathname.startsWith('/api/') && pathname !== '/api') {
      return true;
    }

    if (isPublicPath(pathname)) {
      return true;
    }

    const token = extractToken(request);
    if (!token) {
      throw new UnauthorizedException('Missing authentication token');
    }

    if (token.startsWith(API_TOKEN_PREFIX)) {
      if (isRestrictedPath(pathname)) {
        throw new ForbiddenException(
          'API tokens are not allowed to access user account information',
        );
      }

      const identity = await this.apiKeyService.validateToken(token);

      // 与 JWT payload 保持同形，@CurrentUser('sub') / 'role' 等无需改动
      (request as Request & { user: unknown }).user = {
        sub: identity.userId,
        email: identity.email,
        role: identity.role,
        tokenType: 'api-key',
        apiKeyId: identity.id,
      };

      return true;
    }

    // VIP 的 profile / create-order 使用独立的 tokenStore 令牌，由控制器自行校验。
    if (CUSTOM_AUTH_PATHS.has(pathname)) {
      return true;
    }

    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret: this.configService.get<string>('app.jwtSecret'),
      });
      (request as Request & { user: unknown }).user = payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }

    return true;
  }
}
