import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { rateLimit, resetRateLimits } from '../lib/rateLimit';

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
});
