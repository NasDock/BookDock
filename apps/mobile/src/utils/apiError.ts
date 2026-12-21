/**
 * 从 axios 错误（或普通 Error）中提取后端返回的可读提示文案。
 * 后端 NestJS 异常响应通常为 { message: string | string[], error, statusCode }。
 */
export function getApiErrorMessage(err: unknown, fallback: string): string {
  const e = err as any;
  const raw = e?.response?.data?.message ?? e?.response?.data?.error ?? e?.message;
  if (Array.isArray(raw)) {
    const joined = raw.filter(Boolean).join('；');
    return joined || fallback;
  }
  if (typeof raw === 'string' && raw.trim()) return raw;
  return fallback;
}

/** 读取 HTTP 状态码（非 axios 错误返回 undefined） */
export function getApiErrorStatus(err: unknown): number | undefined {
  const e = err as any;
  return typeof e?.response?.status === 'number' ? e.response.status : undefined;
}
