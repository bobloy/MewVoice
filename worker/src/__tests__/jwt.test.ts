import { describe, it, expect } from 'vitest';
import { SignJWT } from 'jose';
import {
  createJwtToken,
  verifyJwtToken,
  getCookieValue,
  getSessionCookieName,
  COOKIE_NAME,
  HOST_COOKIE_NAME,
} from '../lib/jwt';

const STRONG_SECRET = '0123456789abcdef0123456789abcdef';

describe('jwt helpers', () => {
  it('creates and verifies valid HS256 JWT with strict issuer/audience/iat/exp claims', async () => {
    const token = await createJwtToken(
      { steam_id: '76561198000000001', persona_name: 'Meow', avatar_url: 'https://avatars.steamstatic.com/a.jpg' },
      STRONG_SECRET,
    );
    const payload = await verifyJwtToken(token, STRONG_SECRET);
    expect(payload).toMatchObject({
      steam_id: '76561198000000001',
      persona_name: 'Meow',
      avatar_url: 'https://avatars.steamstatic.com/a.jpg',
    });
    expect(typeof payload?.exp).toBe('number');
  });

  it('enforces minimum 32-character secret length', async () => {
    await expect(
      createJwtToken({ steam_id: '42', persona_name: 'Short', avatar_url: '' }, 'too-short-secret'),
    ).rejects.toThrow(/32/);

    const validToken = await createJwtToken({ steam_id: '42', persona_name: 'Ok', avatar_url: '' }, STRONG_SECRET);
    expect(await verifyJwtToken(validToken, 'too-short-secret')).toBeNull();
  });

  it('rejects tokens missing iat, wrong iss/aud, or wrong alg', async () => {
    const key = new TextEncoder().encode(STRONG_SECRET);

    const missingIat = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: '' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('mewvoice')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(missingIat, STRONG_SECRET)).toBeNull();

    const wrongIss = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: '' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('other')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(wrongIss, STRONG_SECRET)).toBeNull();

    const wrongAud = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: '' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('mewvoice')
      .setAudience('other')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(wrongAud, STRONG_SECRET)).toBeNull();

    const wrongAlg = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: '' })
      .setProtectedHeader({ alg: 'HS384' })
      .setIssuedAt()
      .setIssuer('mewvoice')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(wrongAlg, STRONG_SECRET)).toBeNull();
  });

  it('validates decoded steam_id, persona_name, and avatar_url claims', async () => {
    const key = new TextEncoder().encode(STRONG_SECRET);

    const badSteamId = await new SignJWT({ steam_id: 'not-numeric', persona_name: 'A', avatar_url: '' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('mewvoice')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(badSteamId, STRONG_SECRET)).toBeNull();

    const jsAvatar = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: 'javascript:alert(1)' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('mewvoice')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(jsAvatar, STRONG_SECRET)).toBeNull();

    const httpAvatar = await new SignJWT({ steam_id: '42', persona_name: 'A', avatar_url: 'http://example.com/a.png' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('mewvoice')
      .setAudience('mewvoice')
      .setExpirationTime('1h')
      .sign(key);
    expect(await verifyJwtToken(httpAvatar, STRONG_SECRET)).toBeNull();
  });

  it('selects __Host- cookie prefix on HTTPS and escapes regex characters in getCookieValue', () => {
    expect(getSessionCookieName('https://mewvoice.com')).toBe(HOST_COOKIE_NAME);
    expect(getSessionCookieName('http://localhost:5173')).toBe(COOKIE_NAME);

    expect(getCookieValue('axb=wrong; a.b=right', 'a.b')).toBe('right');
    expect(getCookieValue('axb=wrong', 'a.b')).toBeNull();
  });
});
