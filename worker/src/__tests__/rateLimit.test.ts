import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import {
  rateLimit,
  resetRateLimits,
  normalizeClientIp,
  getRateLimitEntryCount,
  MAX_ENTRIES,
} from '../lib/rateLimit';

describe('rateLimit middleware', () => {
  beforeEach(() => {
    resetRateLimits();
  });

  it('allows up to limit and returns 429 with Retry-After afterwards', async () => {
    const app = new Hono();
    app.get('/t', rateLimit({ bucket: 'b', limit: 2, windowMs: 60_000 }), (c) => c.text('ok'));

    const r1 = await app.request('/t', { headers: { 'CF-Connecting-IP': '1.2.3.4' } });
    expect(r1.status).toBe(200);
    expect(r1.headers.get('X-RateLimit-Remaining')).toBe('1');

    const r2 = await app.request('/t', { headers: { 'CF-Connecting-IP': '1.2.3.4' } });
    expect(r2.status).toBe(200);
    expect(r2.headers.get('X-RateLimit-Remaining')).toBe('0');

    const r3 = await app.request('/t', { headers: { 'CF-Connecting-IP': '1.2.3.4' } });
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Different IP is isolated
    const r4 = await app.request('/t', { headers: { 'CF-Connecting-IP': '5.6.7.8' } });
    expect(r4.status).toBe(200);
  });

  it('isolates separate buckets for the same IP', async () => {
    const app = new Hono();
    app.get('/a', rateLimit({ bucket: 'a', limit: 1, windowMs: 60_000 }), (c) => c.text('a'));
    app.get('/b', rateLimit({ bucket: 'b', limit: 1, windowMs: 60_000 }), (c) => c.text('b'));

    expect((await app.request('/a', { headers: { 'CF-Connecting-IP': '1.1.1.1' } })).status).toBe(200);
    expect((await app.request('/a', { headers: { 'CF-Connecting-IP': '1.1.1.1' } })).status).toBe(429);
    expect((await app.request('/b', { headers: { 'CF-Connecting-IP': '1.1.1.1' } })).status).toBe(200);
  });

  it('normalizes IPv6 addresses to /64 and preserves IPv4-mapped IPv6 addresses', async () => {
    expect(normalizeClientIp('2001:0db8:abcd:0012::1')).toBe('2001:db8:abcd:12::/64');
    expect(normalizeClientIp('2001:db8:abcd:12:ffff:ffff:ffff:ffff')).toBe('2001:db8:abcd:12::/64');
    expect(normalizeClientIp('2001:db8:abcd:13::1')).toBe('2001:db8:abcd:13::/64');
    expect(normalizeClientIp('::ffff:192.0.2.55')).toBe('192.0.2.55');

    const app = new Hono();
    app.get('/v6', rateLimit({ bucket: 'v6', limit: 1, windowMs: 60_000 }), (c) => c.text('ok'));

    expect((await app.request('/v6', { headers: { 'CF-Connecting-IP': '2001:db8:1:2::1' } })).status).toBe(200);
    // Same /64 prefix shares bucket
    expect((await app.request('/v6', { headers: { 'CF-Connecting-IP': '2001:db8:1:2::abcd' } })).status).toBe(429);
    // Different /64 prefix is isolated
    expect((await app.request('/v6', { headers: { 'CF-Connecting-IP': '2001:db8:1:3::1' } })).status).toBe(200);
  });

  it('ignores X-Forwarded-For when SITE_ORIGIN is HTTPS', async () => {
    const app = new Hono<{ Bindings: { SITE_ORIGIN: string } }>();
    app.get('/t', rateLimit({ bucket: 'xff', limit: 1, windowMs: 60_000 }), (c) => c.text('ok'));

    const prodEnv = { SITE_ORIGIN: 'https://mewvoice.com' };
    const r1 = await app.fetch(
      new Request('https://mewvoice.com/t', { headers: { 'X-Forwarded-For': '10.0.0.1' } }),
      prodEnv,
    );
    expect(r1.status).toBe(200);

    // Changing X-Forwarded-For does NOT bypass limit in HTTPS production (both map to 'unknown')
    const r2 = await app.fetch(
      new Request('https://mewvoice.com/t', { headers: { 'X-Forwarded-For': '10.0.0.2' } }),
      prodEnv,
    );
    expect(r2.status).toBe(429);

    // Local HTTP dev still respects X-Forwarded-For
    resetRateLimits();
    const devEnv = { SITE_ORIGIN: 'http://localhost:5173' };
    expect(
      (await app.fetch(new Request('http://localhost:8787/t', { headers: { 'X-Forwarded-For': '10.0.0.1' } }), devEnv)).status,
    ).toBe(200);
    expect(
      (await app.fetch(new Request('http://localhost:8787/t', { headers: { 'X-Forwarded-For': '10.0.0.2' } }), devEnv)).status,
    ).toBe(200);
  });

  it('evicts oldest entries to stay strictly within MAX_ENTRIES', async () => {
    const app = new Hono();
    app.get('/flood', rateLimit({ bucket: 'flood', limit: 5, windowMs: 60_000 }), (c) => c.text('ok'));

    for (let i = 0; i < MAX_ENTRIES + 50; i++) {
      const a = (i >> 8) & 0xff;
      const b = i & 0xff;
      const res = await app.request('/flood', { headers: { 'CF-Connecting-IP': `10.1.${a}.${b}` } });
      expect(res.status).toBe(200);
    }

    expect(getRateLimitEntryCount()).toBeLessThanOrEqual(MAX_ENTRIES);
  });
});
