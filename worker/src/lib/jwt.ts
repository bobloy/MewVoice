import { SignJWT, jwtVerify } from 'jose';
import type { SteamProfile, JwtPayload } from '../types';

const COOKIE_NAME = 'mewvoice_session';
const HOST_COOKIE_NAME = '__Host-mewvoice_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days
const MIN_JWT_SECRET_LENGTH = 32;
const JWT_ISSUER = 'mewvoice';
const JWT_AUDIENCE = 'mewvoice';

export { COOKIE_NAME, HOST_COOKIE_NAME, COOKIE_MAX_AGE, MIN_JWT_SECRET_LENGTH };

export function getSessionCookieName(siteOrigin: string): string {
  return siteOrigin.startsWith('https://') ? HOST_COOKIE_NAME : COOKIE_NAME;
}

export async function createJwtToken(profile: SteamProfile, secret: string): Promise<string> {
  if (typeof secret !== 'string' || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters`);
  }
  const key = new TextEncoder().encode(secret);
  return new SignJWT({
    steam_id: profile.steam_id,
    persona_name: profile.persona_name,
    avatar_url: profile.avatar_url,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setExpirationTime('7d')
    .sign(key);
}

export async function verifyJwtToken(token: string, secret: string): Promise<JwtPayload | null> {
  if (typeof secret !== 'string' || secret.length < MIN_JWT_SECRET_LENGTH) {
    return null;
  }
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      requiredClaims: ['exp', 'iat'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (
      typeof payload.steam_id !== 'string' ||
      !/^\d+$/.test(payload.steam_id) ||
      typeof payload.persona_name !== 'string' ||
      payload.persona_name.length > 256 ||
      typeof payload.avatar_url !== 'string' ||
      payload.avatar_url.length > 2048 ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    if (payload.avatar_url !== '') {
      try {
        const parsedAvatar = new URL(payload.avatar_url);
        if (parsedAvatar.protocol !== 'https:') return null;
      } catch {
        return null;
      }
    }

    return {
      steam_id: payload.steam_id,
      persona_name: payload.persona_name,
      avatar_url: payload.avatar_url,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader || !name) return null;
  const escaped = escapeRegExp(name);
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
  return match ? match[1] : null;
}
