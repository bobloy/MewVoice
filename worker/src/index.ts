import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from './types';
import { authRoutes } from './routes/auth';
import { voicepackRoutes } from './routes/voicepacks';
import { cleanupExpiredBuilds } from './lib/cleanup';

const app = new Hono<{ Bindings: Env }>();

const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

function isAllowedOrigin(origin: string, siteOrigin: string): boolean {
  if (origin === siteOrigin) return true;
  if (!siteOrigin.startsWith('https://') && /^http:\/\/localhost(:\d+)?$/.test(origin)) {
    return true;
  }
  return false;
}

function isAuthenticatedMutatingRoute(method: string, path: string): boolean {
  if (method === 'POST' && path === '/api/auth/logout') return true;
  if (method === 'POST' && /^\/api\/voicepacks\/[^/]+\/(publish|vote)$/.test(path)) return true;
  if (method === 'DELETE' && /^\/api\/voicepacks\/[^/]+$/.test(path)) return true;
  return false;
}

// Security headers on every response (runs outermost so even 403/429 responses get headers)
app.use('*', async (c, next) => {
  await next();
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.res.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  if (c.env.SITE_ORIGIN.startsWith('https://')) {
    c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (c.req.path.startsWith('/api/auth/')) {
    c.res.headers.set('Cache-Control', 'private, no-store');
  }
});

// CORS — in production, SPA and API share the same domain. Localhost is only
// permitted when SITE_ORIGIN is non-HTTPS (local dev).
app.use('/api/*', cors({
  origin: (origin, c) => {
    const siteOrigin = (c.env as Env).SITE_ORIGIN;
    return isAllowedOrigin(origin, siteOrigin) ? origin : null;
  },
  credentials: true,
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'X-Requested-With', 'X-Build-Token'],
  exposeHeaders: ['X-MewVoice-SHA256'],
}));

// CSRF protection for mutating /api/* requests
app.use('/api/*', async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return next();
  }

  const origin = c.req.header('Origin');
  if (origin !== undefined && !isAllowedOrigin(origin, c.env.SITE_ORIGIN)) {
    return c.json({ detail: 'Forbidden origin' }, 403);
  }

  const secFetchSite = c.req.header('Sec-Fetch-Site');
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
    return c.json({ detail: 'Cross-site request blocked' }, 403);
  }

  if (isAuthenticatedMutatingRoute(method, c.req.path)) {
    if (c.req.header('X-Requested-With') !== 'fetch') {
      return c.json({ detail: 'Missing required X-Requested-With header' }, 403);
    }
  }

  return next();
});

// Routes
app.route('/api/auth', authRoutes);
app.route('/api/voicepacks', voicepackRoutes);

// Health check
app.get('/api/health', (c) => c.json({ status: 'ok', version: '1.0.0' }));

export { app };

export default {
  fetch: app.fetch,
  // Daily cron (see wrangler.json): purge unpublished builds past their 7-day download window
  // and expired OpenID response nonces.
  scheduled: async (_event: ScheduledEvent, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(cleanupExpiredBuilds(env));
  },
};
