import { realpathSync } from 'fs';
import { basename, dirname, resolve, sep } from 'path';

/**
 * Thrown when a user supplied path would escape the directory the
 * application is allowed to read from / write to.
 *
 * Every HTTP endpoint that accepts a path must funnel it through
 * `normalizeRelativePath` / `resolveWithinRoot` so that payloads like
 * `../../etc/passwd`, `%2e%2e%2f` or a symlink pointing outside of the
 * authorized directory are rejected instead of being handed to the
 * filesystem layer.
 */
export class UnsafePathError extends Error {
  constructor(message = '非法的文件路径') {
    super(message);
    this.name = 'UnsafePathError';
  }
}

const MAX_DECODE_ROUNDS = 3;

/**
 * Percent-decode a path the same way the HTTP layer does, but keep
 * decoding while the value still looks encoded.
 *
 * This catches double encoded traversal payloads such as
 * `%252e%252e%252f`, which only turn into `../` after a *second*
 * decode further down the stack (and would therefore pass a naive
 * `startsWith()` check performed after the first decode).
 */
export function decodePathFully(raw: string): string {
  let current = typeof raw === 'string' ? raw : '';
  for (let i = 0; i < MAX_DECODE_ROUNDS; i++) {
    if (!/%[0-9a-fA-F]{2}/.test(current)) break;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      // Malformed escape sequence: keep the raw value. The segment
      // checks in normalizeRelativePath() reject anything suspicious.
      break;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

/**
 * Normalize a user supplied *relative* path.
 *
 * - rejects NUL bytes
 * - rejects any `..` segment (checked after repeated percent-decoding)
 * - treats `\` as a separator so Windows style payloads cannot slip by
 * - drops `.` and empty segments
 *
 * The returned value always uses `/` as separator and never contains a
 * leading slash, so it is safe to join onto an authorized root.
 */
export function normalizeRelativePath(raw: string): string {
  const decoded = decodePathFully(raw ?? '');
  if (decoded.includes('\0')) {
    throw new UnsafePathError('路径包含非法字符');
  }

  const segments = decoded.split(/[\\/]+/);
  const safe: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new UnsafePathError('路径不能包含上级目录');
    }
    safe.push(segment);
  }
  return safe.join('/');
}

/**
 * True when `child` is `parent` itself or lives below it.
 *
 * The comparison is done on whole path segments, so `/vol1/share` does
 * not match `/vol1/share-other`.
 */
export function isPathInside(parent: string, child: string): boolean {
  if (child === parent) return true;
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return child.startsWith(prefix);
}

/**
 * Resolve symlinks as far as possible. For paths that do not exist yet
 * the closest existing ancestor is resolved and the remaining segments
 * are appended, so a symlinked parent directory is still detected.
 */
export function realPathBestEffort(target: string): string {
  let current = resolve(target);
  const tail: string[] = [];

  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(current);
      return tail.length ? resolve(real, ...tail) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.unshift(basename(current));
      current = parent;
    }
  }
  return resolve(target);
}

/**
 * Resolve `relativePath` inside `rootDir` and make sure the result
 * stays inside `rootDir` — both for the normalized path and for the
 * real path behind any symlink.
 *
 * @throws UnsafePathError when the path escapes the authorized root
 */
export function resolveWithinRoot(rootDir: string, relativePath: string): string {
  const base = resolve(rootDir);
  const relative = normalizeRelativePath(relativePath);
  const target = relative ? resolve(base, relative) : base;

  if (!isPathInside(base, target)) {
    throw new UnsafePathError('路径超出允许的目录范围');
  }

  // Symlink check: a link inside the root may point anywhere.
  const realBase = realPathBestEffort(base);
  const realTarget = realPathBestEffort(target);
  if (!isPathInside(realBase, realTarget)) {
    throw new UnsafePathError('路径超出允许的目录范围');
  }

  return target;
}

/**
 * Same as `resolveWithinRoot` but for a path that is already absolute:
 * the path must live inside one of the given roots.
 */
export function assertWithinRoots(absolutePath: string, roots: string[]): string {
  const target = resolve(absolutePath);
  const realTarget = realPathBestEffort(target);

  for (const root of roots) {
    const base = resolve(root);
    if (isPathInside(base, target) && isPathInside(realPathBestEffort(base), realTarget)) {
      return target;
    }
  }

  throw new UnsafePathError('路径超出允许的目录范围');
}

/**
 * Strip the directory part of an uploaded file name and make sure the
 * result is a plain file name (no separators, no `..`).
 */
export function safeFileName(rawName: string): string {
  const name = basename(String(rawName ?? '').replace(/\\/g, '/'));
  const cleaned = name.replace(/[\0\r\n]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new UnsafePathError('非法的文件名');
  }
  return cleaned;
}
