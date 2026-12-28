import type { MiddlewareHandler } from 'hono';

/**
 * Simple fixed-window, per-isolate rate limiter.
 *
 * Workers isolates are ephemeral and not shared, so this is best-effort abuse
 * protection (it blunts bursts from a single client hitting one isolate), not a
 * global quota. Memory is strictly bounded by throttled pruning + oldest-entry
 * eviction.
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

export const MAX_ENTRIES = 2000;
const PRUNE_INTERVAL_MS = 30_000;

const entries = new Map<string, Entry>();
let lastPruneAt = 0;

/** Clear all tracked state (used by tests). */
export function resetRateLimits(): void {
  entries.clear();
  lastPruneAt = 0;
}

/** Return current entry count (used by tests). */
export function getRateLimitEntryCount(): number {
  return entries.size;
}

function parseIpv6Groups(ip: string): number[] | null {
  let working = ip;

  // Handle trailing IPv4 dotted-quad (e.g. ::ffff:192.0.2.1)
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    const octets = ipv4Part.split('.');
    if (octets.length !== 4) return null;
    const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : NaN));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  let segments: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    segments = [...left, ...new Array<string>(missing).fill('0'), ...right];
  } else {
    segments = working.split(':');
    if (segments.length !== 8) return null;
  }

  const groups: number[] = [];
  for (const seg of segments) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    groups.push(parseInt(seg, 16));
  }
  return groups;
}

/**
 * Normalize a client IP for rate-limit bucketing:
 * - IPv4 addresses are preserved as-is.
 * - IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) map to their IPv4 address.
 * - Native IPv6 addresses are normalized to their /64 prefix.
 */
export function normalizeClientIp(rawIp: string): string {
  let ip = rawIp.trim().toLowerCase();
  if (!ip) return 'unknown';

  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }

  if (!ip.includes(':')) {
    return ip;
  }

  const groups = parseIpv6Groups(ip);
  if (!groups) return ip;

  // Preserve IPv4-mapped IPv6 addresses individually
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return `${a}.${b}.${c}.${d}`;
  }

  return `${groups[0].toString(16)}:${groups[1].toString(16)}:${groups[2].toString(16)}:${groups[3].toString(16)}::/64`;
}

export function getClientIp(headers: { get(name: string): string | null }, isHttpsOrigin: boolean): string {
  const cf = headers.get('CF-Connecting-IP');
  if (cf) return normalizeClientIp(cf);
  // In production HTTPS behind Cloudflare, ignore spoofable X-Forwarded-For
  if (!isHttpsOrigin) {
    const forwarded = headers.get('X-Forwarded-For');
    if (forwarded) {
      const first = forwarded.split(',')[0]?.trim();
      if (first) return normalizeClientIp(first);
    }
  }
  return 'unknown';
}

function prune(now: number): void {
  for (const [key, entry] of entries) {
    if (entry.resetAt <= now) entries.delete(key);
  }
  lastPruneAt = now;
}

function ensureCapacity(now: number): void {
  if (entries.size < MAX_ENTRIES) return;
  if (now - lastPruneAt >= PRUNE_INTERVAL_MS) {
    prune(now);
  }
  // Evict oldest entries if map is still at capacity
  while (entries.size >= MAX_ENTRIES) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey === undefined) break;
    entries.delete(oldestKey);
  }
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
  const { bucket, limit, windowMs } = options;

  return async (c, next) => {
    const now = Date.now();
    const siteOrigin = (c.env as { SITE_ORIGIN?: string } | undefined)?.SITE_ORIGIN ?? '';
    const isHttpsOrigin = siteOrigin.startsWith('https://');
    const key = `${bucket}:${getClientIp(c.req.raw.headers, isHttpsOrigin)}`;

    let entry = entries.get(key);
    if (!entry || entry.resetAt <= now) {
      if (entry) {
        entries.delete(key);
      } else {
        ensureCapacity(now);
      }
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
