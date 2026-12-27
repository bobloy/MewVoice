import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, JwtPayload } from '../types';
import {
  createJwtToken,
  verifyJwtToken,
  COOKIE_NAME,
  HOST_COOKIE_NAME,
  COOKIE_MAX_AGE,
  getSessionCookieName,
} from '../lib/jwt';
import {
  buildSteamOpenIdParams,
  verifySteamOpenId,
  fetchSteamProfile,
  formatSqliteUtcDateTime,
  STEAM_OPENID_URL,
} from '../lib/steam';
import { randomHex, timingSafeEqual } from '../lib/crypto';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { rateLimit } from '../lib/rateLimit';

export const authRoutes = new Hono<{ Bindings: Env }>();

const OAUTH_STATE_COOKIE = 'mewvoice_oauth_state';
const OAUTH_STATE_MAX_AGE = 300; // 5 minutes
const NONCE_RETENTION_MS = 15 * 60 * 1000; // 15 minutes (> +/-10 min OpenID skew window)
const steamAuthLimit = rateLimit({ bucket: 'steam-auth', limit: 20, windowMs: 5 * 60_000 });

/** Restrict DEV_STEAM_ID bypass strictly to http://localhost or http://127.0.0.1 origins. */
function isLocalDevOrigin(siteOrigin: string): boolean {
  try {
    const parsed = new URL(siteOrigin);
    return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

// Never cache auth responses in shared or browser caches
authRoutes.use('*', async (c, next) => {
  await next();
  c.res.headers.set('Cache-Control', 'private, no-store');
});

/** Redirect to Steam's OpenID login page (or dev bypass) */
authRoutes.get('/steam/login', steamAuthLimit, async (c) => {
  const env = c.env;
  const isHttps = env.SITE_ORIGIN.startsWith('https://');

  // Dev bypass: strictly limited to http://localhost or http://127.0.0.1.
  if (env.DEV_STEAM_ID && isLocalDevOrigin(env.SITE_ORIGIN)) {
    const profile = await fetchSteamProfile(env.DEV_STEAM_ID, env.STEAM_API_KEY);
    const token = await createJwtToken(profile, env.JWT_SECRET);
    setCookie(c, getSessionCookieName(env.SITE_ORIGIN), token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttps,
      maxAge: COOKIE_MAX_AGE,
      path: '/',
    });
    return c.redirect(env.SITE_ORIGIN, 302);
  }

  // Login CSRF protection: bind OpenID callback to a per-browser state cookie
  const state = randomHex(16); // 128-bit random token
  setCookie(c, OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    maxAge: OAUTH_STATE_MAX_AGE,
    path: '/api/auth/steam/callback',
  });

  const returnTo = `${env.SITE_ORIGIN}/api/auth/steam/callback?state=${state}`;
  const realm = `${env.SITE_ORIGIN}/`;
  const params = buildSteamOpenIdParams(returnTo, realm);
  const qs = new URLSearchParams(params).toString();
  return c.redirect(`${STEAM_OPENID_URL}?${qs}`, 302);
});

/** Handle Steam's OpenID callback */
authRoutes.get('/steam/callback', steamAuthLimit, async (c) => {
  const env = c.env;
  const isHttps = env.SITE_ORIGIN.startsWith('https://');

  // Always read and immediately clear the single-use OAuth state cookie
  const cookieState = getCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/api/auth/steam/callback',
  });

  const reqUrl = new URL(c.req.url);
  const stateValues = reqUrl.searchParams.getAll('state');
  const queryState = stateValues.length === 1 ? stateValues[0] : null;
  if (
    !cookieState ||
    !queryState ||
    !/^[0-9a-f]{32}$/.test(queryState) ||
    !timingSafeEqual(cookieState, queryState)
  ) {
    return c.redirect(`${env.SITE_ORIGIN}/?auth_error=1`, 302);
  }

  const queryParams: Record<string, string> = {};
  for (const [key, value] of reqUrl.searchParams) {
    if (key.startsWith('openid.') && Object.hasOwn(queryParams, key)) {
      return c.redirect(`${env.SITE_ORIGIN}/?auth_error=1`, 302);
    }
    queryParams[key] = value;
  }

  const expectedReturnTo = `${env.SITE_ORIGIN}/api/auth/steam/callback?state=${queryState}`;
  const steamId = await verifySteamOpenId(queryParams, expectedReturnTo);
  if (!steamId) {
    return c.redirect(`${env.SITE_ORIGIN}/?auth_error=1`, 302);
  }

  // Enforce single-use OpenID response_nonce replay protection in D1
  const nonce = queryParams['openid.response_nonce'];
  const expiresAt = formatSqliteUtcDateTime(Date.now() + NONCE_RETENTION_MS);
  try {
    const insertRes = await env.DB.prepare(
      'INSERT INTO openid_nonces (nonce, expires_at) VALUES (?, ?)',
    )
      .bind(nonce, expiresAt)
      .run();
    if (insertRes && 'success' in insertRes && !insertRes.success) {
      return c.redirect(`${env.SITE_ORIGIN}/?auth_error=1`, 302);
    }
  } catch {
    // Unique constraint violation (replayed nonce) or DB error -> reject login
    return c.redirect(`${env.SITE_ORIGIN}/?auth_error=1`, 302);
  }

  const profile = await fetchSteamProfile(steamId, env.STEAM_API_KEY);
  const token = await createJwtToken(profile, env.JWT_SECRET);
  setCookie(c, getSessionCookieName(env.SITE_ORIGIN), token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  });
  return c.redirect(env.SITE_ORIGIN, 302);
});

/** Return the current logged-in user, or null */
authRoutes.get('/me', async (c) => {
  const payload = await getCurrentUser(c);
  if (!payload) return c.json({ user: null });

  return c.json({
    user: {
      steamId: payload.steam_id,
      personaName: payload.persona_name,
      avatarUrl: payload.avatar_url,
    },
  });
});

/** Clear both __Host- and legacy session cookies */
authRoutes.post('/logout', (c) => {
  const isHttps = c.env.SITE_ORIGIN.startsWith('https://');
  deleteCookie(c, HOST_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: true,
  });
  deleteCookie(c, COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
  });
  return c.json({ ok: true });
});

/**
 * Helper: Get the current user from the request session cookie.
 * Returns null if not authenticated.
 */
export async function getCurrentUser(c: Context<{ Bindings: Env }>): Promise<JwtPayload | null> {
  const cookieName = getSessionCookieName(c.env.SITE_ORIGIN);
  const token = getCookie(c, cookieName);
  if (!token) return null;
  return verifyJwtToken(token, c.env.JWT_SECRET);
}

/**
 * Helper: Require authentication. Throws if not logged in.
 */
export async function requireUser(c: Context<{ Bindings: Env }>): Promise<JwtPayload> {
  const user = await getCurrentUser(c);
  if (!user) throw new Error('Login required');
  return user;
}
