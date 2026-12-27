import type { SteamProfile } from '../types';

const STEAM_OPENID_URL = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const STEAM_CLAIMED_ID_RE = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;
const NONCE_TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)/;
const NONCE_MAX_LEN = 255;
const NONCE_MAX_SKEW_MS = 10 * 60 * 1000; // +/- 10 minutes

const REQUIRED_SIGNED_FIELDS = [
  'op_endpoint',
  'claimed_id',
  'identity',
  'return_to',
  'response_nonce',
  'assoc_handle',
] as const;

/** Explicit allowlist of OpenID 2.0 parameters forwarded for check_authentication (excludes openid.invalidate_handle). */
const ALLOWED_FORWARD_PARAMS = [
  'openid.ns',
  'openid.op_endpoint',
  'openid.claimed_id',
  'openid.identity',
  'openid.return_to',
  'openid.response_nonce',
  'openid.assoc_handle',
  'openid.signed',
  'openid.sig',
] as const;

export { STEAM_OPENID_URL };

/** Build query parameters for Steam OpenID 2.0 authentication request */
export function buildSteamOpenIdParams(returnTo: string, realm: string): Record<string, string> {
  return {
    'openid.ns': OPENID_NS,
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': realm,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
  };
}

function urlsMatchExactly(actual: string, expected: string): boolean {
  let actualUrl: URL;
  let expectedUrl: URL;
  try {
    actualUrl = new URL(actual);
    expectedUrl = new URL(expected);
  } catch {
    return false;
  }

  if (actualUrl.origin !== expectedUrl.origin) return false;
  if (actualUrl.pathname !== expectedUrl.pathname) return false;
  if (actualUrl.hash !== expectedUrl.hash) return false;

  const actualParams = [...actualUrl.searchParams.entries()];
  const expectedParams = [...expectedUrl.searchParams.entries()];
  if (actualParams.length !== expectedParams.length) return false;

  for (let i = 0; i < expectedParams.length; i++) {
    if (
      actualParams[i][0] !== expectedParams[i][0] ||
      actualParams[i][1] !== expectedParams[i][1]
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Validate OpenID 2.0 response_nonce format and +/- 10-minute freshness window.
 * Returns the parsed timestamp in epoch milliseconds, or null if invalid/stale.
 */
export function parseOpenIdNonceTimestamp(nonce: string, nowMs: number = Date.now()): number | null {
  if (!nonce || nonce.length > NONCE_MAX_LEN) return null;
  // Reject ASCII control characters
  for (let i = 0; i < nonce.length; i++) {
    const code = nonce.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }

  const match = NONCE_TS_RE.exec(nonce);
  if (!match) return null;

  const isoTimestamp = match[1];
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return null;
  // Reject rolled-over invalid calendar dates (e.g. Feb 31)
  if (`${new Date(ts).toISOString().slice(0, 19)}Z` !== isoTimestamp) return null;

  if (Math.abs(nowMs - ts) > NONCE_MAX_SKEW_MS) return null;
  return ts;
}

/** Format epoch ms as SQLite UTC datetime string (`YYYY-MM-DD HH:MM:SS`) for `datetime('now')` comparison. */
export function formatSqliteUtcDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString().replace('T', ' ').slice(0, 19);
}

/** Verify a Steam OpenID 2.0 callback strictly per OpenID 2.0 Section 11. Returns 17-digit Steam ID or null. */
export async function verifySteamOpenId(
  params: Record<string, string>,
  expectedReturnTo: string,
): Promise<string | null> {
  if (params['openid.mode'] !== 'id_res') return null;
  if (params['openid.ns'] !== OPENID_NS) return null;
  if (params['openid.op_endpoint'] !== STEAM_OPENID_URL) return null;

  // Validate return_to matches expected callback URL (exact origin, pathname, and query state)
  const returnTo = params['openid.return_to'] || '';
  if (!urlsMatchExactly(returnTo, expectedReturnTo)) return null;

  // Validate signature metadata and required signed fields
  if (!params['openid.sig'] || !params['openid.assoc_handle']) return null;
  const signedRaw = params['openid.signed'] || '';
  const signedFields = new Set(signedRaw.split(','));
  if (signedFields.has('invalidate_handle')) return null;
  for (const field of REQUIRED_SIGNED_FIELDS) {
    if (!signedFields.has(field)) return null;
  }

  // Validate claimed_id and identity match the Steam 64-bit ID format and each other
  const claimedId = params['openid.claimed_id'] || '';
  const claimedMatch = STEAM_CLAIMED_ID_RE.exec(claimedId);
  if (!claimedMatch) return null;
  if (params['openid.identity'] !== claimedId) return null;
  const steamId = claimedMatch[1];

  // Validate response_nonce timestamp is within +/- 10 minutes and length <= 255
  const nonce = params['openid.response_nonce'] || '';
  if (parseOpenIdNonceTimestamp(nonce) === null) return null;

  // Build allowlisted check_authentication payload (explicitly excluding openid.invalidate_handle)
  const validationParams = new URLSearchParams();
  validationParams.set('openid.mode', 'check_authentication');
  for (const key of ALLOWED_FORWARD_PARAMS) {
    const val = params[key];
    if (typeof val === 'string') {
      validationParams.set(key, val);
    }
  }

  let resp: Response;
  try {
    resp = await fetch(STEAM_OPENID_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: validationParams.toString(),
    });
  } catch {
    return null;
  }

  if (!resp.ok) return null;

  const text = (await resp.text()).replace(/\r\n/g, '\n');
  if (!/^is_valid:true$/m.test(text)) return null;

  return steamId;
}

/** Fetch a Steam user's profile via the Steam Web API */
export async function fetchSteamProfile(steamId: string, apiKey: string): Promise<SteamProfile> {
  if (!apiKey) {
    return {
      steam_id: steamId,
      persona_name: `User_${steamId.slice(-4)}`,
      avatar_url: '',
    };
  }

  const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(apiKey)}&steamids=${encodeURIComponent(steamId)}`;
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      return { steam_id: steamId, persona_name: 'Unknown', avatar_url: '' };
    }
    const data = await resp.json() as { response?: { players?: Array<{ personaname?: string; avatarmedium?: string }> } };
    const players = data?.response?.players || [];

    if (players.length === 0) {
      return { steam_id: steamId, persona_name: 'Unknown', avatar_url: '' };
    }

    return {
      steam_id: steamId,
      persona_name: players[0].personaname || 'Unknown',
      avatar_url: players[0].avatarmedium || '',
    };
  } catch {
    return { steam_id: steamId, persona_name: 'Unknown', avatar_url: '' };
  }
}
