import type { MiddlewareHandler } from 'hono';

/**
 * Simple fixed-window, per-isolate rate limiter.
 *
 * Workers isolates are ephemeral and not shared, so this is best-effort abuse
 * protection (it blunts bursts from a single client hitting one isolate), not a
 * global quota. Memory is bounded by pruning expired entries.
 */

export interface RateLimitOptions {
  /** Logical bucket name (limits are tracked per bucket + client IP). */
  bucket: string;
  /** Max requests allowed per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

interface Entry {
  count: number;
  resetAt: number;
}

const MAX_ENTRIES = 2000;
const entries = new Map<string, Entry>();

/** Clear all tracked state (used by tests). */
export function resetRateLimits(): void {
  entries.clear();
}

function clientIp(headers: { get(name: string): string | null }): string {
  const cf = headers.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  const forwarded = headers.get('X-Forwarded-For');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (entry.resetAt <= now) entries.delete(key);
  }
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
  const { bucket, limit, windowMs } = options;

  return async (c, next) => {
    const now = Date.now();
    if (entries.size > MAX_ENTRIES) prune(now);

    const key = `${bucket}:${clientIp(c.req.raw.headers)}`;
    let entry = entries.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      entries.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    c.header('X-RateLimit-Limit', String(limit));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(resetSeconds));

    if (entry.count > limit) {
      c.header('Retry-After', String(resetSeconds));
      return c.json({ detail: 'Too many requests. Please try again later.' }, 429);
    }

    await next();
  };
}
