import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  verifySteamOpenId,
  parseOpenIdNonceTimestamp,
  formatSqliteUtcDateTime,
  STEAM_OPENID_URL,
} from '../lib/steam';

const EXPECTED_RETURN_TO = 'https://mewvoice.com/api/auth/steam/callback?state=0123456789abcdef0123456789abcdef';
const VALID_STEAM_ID = '76561198012345678';

function makeValidOpenIdParams(overrides: Record<string, string> = {}): Record<string, string> {
  const nowIso = `${new Date().toISOString().slice(0, 19)}Z`;
  return {
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'id_res',
    'openid.op_endpoint': STEAM_OPENID_URL,
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${VALID_STEAM_ID}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${VALID_STEAM_ID}`,
    'openid.return_to': EXPECTED_RETURN_TO,
    'openid.response_nonce': `${nowIso}uniqueNonce123`,
    'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    'openid.sig': 'dGVzdHNpZ25hdHVyZQ==',
    ...overrides,
  };
}

describe('verifySteamOpenId', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('verifies a valid Steam OpenID assertion and allowlists forwarded params', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n', { status: 200 }),
    );

    const params = makeValidOpenIdParams({
      'openid.invalidate_handle': 'evil-handle',
      'openid.extra_injected': 'drop-me',
      state: '0123456789abcdef0123456789abcdef',
    });

    const steamId = await verifySteamOpenId(params, EXPECTED_RETURN_TO);
    expect(steamId).toBe(VALID_STEAM_ID);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(STEAM_OPENID_URL);
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('openid.mode')).toBe('check_authentication');
    expect(body.has('openid.invalidate_handle')).toBe(false);
    expect(body.has('openid.extra_injected')).toBe(false);
    expect(body.has('state')).toBe(false);
    expect(body.get('openid.claimed_id')).toBe(`https://steamcommunity.com/openid/id/${VALID_STEAM_ID}`);
  });

  it('rejects invalid mode, namespace, or op_endpoint before calling Steam', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.mode': 'cancel' }), EXPECTED_RETURN_TO)).toBeNull();
    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.ns': 'http://evil.example/ns' }), EXPECTED_RETURN_TO)).toBeNull();
    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.op_endpoint': 'https://evil.example/openid' }), EXPECTED_RETURN_TO)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects mismatched openid.return_to (origin, path, state, or extra query)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({ 'openid.return_to': 'https://evil.example/api/auth/steam/callback?state=0123456789abcdef0123456789abcdef' }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({ 'openid.return_to': 'https://mewvoice.com/api/auth/steam/callback?state=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({ 'openid.return_to': `${EXPECTED_RETURN_TO}&extra=1` }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects assertions missing required fields in openid.signed', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({ 'openid.signed': 'op_endpoint,claimed_id,identity,response_nonce,assoc_handle' }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({ 'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle,invalidate_handle' }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects invalid claimed_id format or identity mismatch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({
          'openid.claimed_id': 'https://evil.example/openid/id/76561198012345678',
          'openid.identity': 'https://evil.example/openid/id/76561198012345678',
        }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({
          'openid.claimed_id': 'https://steamcommunity.com/openid/id/12345',
          'openid.identity': 'https://steamcommunity.com/openid/id/12345',
        }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(
      await verifySteamOpenId(
        makeValidOpenIdParams({
          'openid.identity': 'https://steamcommunity.com/openid/id/76561198999999999',
        }),
        EXPECTED_RETURN_TO,
      ),
    ).toBeNull();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects stale, future, malformed, or overly long response_nonce', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const oldIso = `${new Date(Date.now() - 11 * 60_000).toISOString().slice(0, 19)}Z`;
    const futureIso = `${new Date(Date.now() + 11 * 60_000).toISOString().slice(0, 19)}Z`;
    const nowIso = `${new Date().toISOString().slice(0, 19)}Z`;

    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.response_nonce': `${oldIso}abc` }), EXPECTED_RETURN_TO)).toBeNull();
    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.response_nonce': `${futureIso}abc` }), EXPECTED_RETURN_TO)).toBeNull();
    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.response_nonce': 'not-a-timestamp' }), EXPECTED_RETURN_TO)).toBeNull();
    expect(await verifySteamOpenId(makeValidOpenIdParams({ 'openid.response_nonce': `${nowIso}${'a'.repeat(240)}` }), EXPECTED_RETURN_TO)).toBeNull();
    expect(parseOpenIdNonceTimestamp('2026-02-31T12:00:00Zabc', Date.parse('2026-03-03T12:00:00Z'))).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('requires resp.ok and exact line /^is_valid:true$/m on Steam response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('is_valid:true\n', { status: 500 }),
    );
    expect(await verifySteamOpenId(makeValidOpenIdParams(), EXPECTED_RETURN_TO)).toBeNull();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('ns:http://specs.openid.net/auth/2.0\nfoo_is_valid:true\n', { status: 200 }),
    );
    expect(await verifySteamOpenId(makeValidOpenIdParams(), EXPECTED_RETURN_TO)).toBeNull();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true_extra\n', { status: 200 }),
    );
    expect(await verifySteamOpenId(makeValidOpenIdParams(), EXPECTED_RETURN_TO)).toBeNull();
  });

  it('formats SQLite UTC datetime without T/Z separators', () => {
    expect(formatSqliteUtcDateTime(Date.parse('2026-12-27T09:15:30.456Z'))).toBe('2026-12-27 09:15:30');
  });
});
