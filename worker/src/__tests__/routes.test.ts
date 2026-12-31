import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { app } from '../index';
import { createJwtToken, COOKIE_NAME, HOST_COOKIE_NAME } from '../lib/jwt';
import { resetRateLimits } from '../lib/rateLimit';
import { STEAM_OPENID_URL } from '../lib/steam';
import { MAX_UPLOAD_BYTES } from '../routes/voicepacks';
import type { Env, PackRow } from '../types';

const TEST_SECRET = 'test-jwt-secret-key-for-routes-integration-12345';

interface StoredObject {
  bytes: Uint8Array;
  sizeOverride?: number;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

function makeValidWavBlob(durationSec = 0.1): Blob {
  const sampleRate = 44100;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  return new Blob([buf], { type: 'audio/wav' });
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function isWithinSevenDays(iso: string): boolean {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return ts > Date.now() - 7 * 24 * 60 * 60 * 1000;
}

interface MockStatement {
  sql: string;
  bound: unknown[];
  bind: (...args: unknown[]) => MockStatement;
  all: () => Promise<{ results: unknown[] }>;
  first: () => Promise<unknown>;
  run: () => Promise<{ success: boolean; meta?: { changes: number }; results?: unknown[] }>;
}

function createMockEnv(overrides: Partial<Env> = {}) {
  const packs = new Map<string, PackRow>();
  const votes = new Map<string, number>(); // `${packId}:${steamId}` -> vote
  const openidNonces = new Map<string, string>();
  const downloadEvents = new Map<string, string>(); // `${packId}:${clientHash}` -> expiresAt
  const r2 = new Map<string, StoredObject>();
  const sqlQueries: Array<{ sql: string; bound: unknown[] }> = [];
  const r2Deletes: string[] = [];
  let r2GetCount = 0;
  let failNextPackInsert = false;
  let forcePublishZeroChanges = false;
  let batchCallCount = 0;

  const toReadableStream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice());
        controller.close();
      },
    });

  const makeStatement = (rawSql: string, bound: unknown[] = []): MockStatement => {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    const executeAll = () => {
      sqlQueries.push({ sql, bound: [...bound] });
      if (sql.startsWith('SELECT p.*, v.vote as user_vote FROM packs p')) {
        const steamId = String(bound[0] ?? '');
        const hasOffset = sql.includes('OFFSET ?');
        const limit = Number(bound[hasOffset ? bound.length - 2 : bound.length - 1]);
        const offset = hasOffset ? Number(bound[bound.length - 1]) : 0;

        let rows = [...packs.values()].filter((p) => p.published === 1);

        // Find minScore binding (after optional LIKE patterns and gender)
        let idx = 1;
        if (sql.includes('LIKE ?')) {
          idx += 4;
        }
        if (sql.includes('p.gender = ?')) {
          const g = String(bound[idx++]);
          rows = rows.filter((p) => p.gender === g);
        }
        const minScore = Number(bound[idx++] ?? 0);
        rows = rows.filter((p) => p.score >= minScore);

        if (sql.includes('p.steam_id = ?')) {
          const author = String(bound[idx++]);
          rows = rows.filter((p) => p.steam_id === author);
        }

        const jsonMatches = [...sql.matchAll(/json_extract\(p\.clip_counts, '\$\.([A-Za-z]+)'\)/g)];
        for (const m of jsonMatches) {
          const action = m[1];
          const minCount = Number(bound[idx++]);
          rows = rows.filter((p) => {
            try {
              const counts = JSON.parse(p.clip_counts) as Record<string, number>;
              return (counts[action] ?? 0) >= minCount;
            } catch {
              return false;
            }
          });
        }

        const isAsc = sql.includes('ORDER BY p.downloads ASC') || sql.includes('ORDER BY p.score ASC') || sql.includes('ORDER BY p.created_at ASC');
        const dirSign = isAsc ? 1 : -1;

        if (sql.includes('ORDER BY p.downloads')) {
          rows.sort(
            (a, b) =>
              dirSign * (a.downloads - b.downloads) ||
              dirSign * a.created_at.localeCompare(b.created_at) ||
              dirSign * a.id.localeCompare(b.id),
          );
        } else if (sql.includes('ORDER BY p.score')) {
          rows.sort(
            (a, b) =>
              dirSign * (a.score - b.score) ||
              dirSign * a.created_at.localeCompare(b.created_at) ||
              dirSign * a.id.localeCompare(b.id),
          );
        } else {
          rows.sort(
            (a, b) =>
              dirSign * a.created_at.localeCompare(b.created_at) ||
              dirSign * a.id.localeCompare(b.id),
          );
        }

        // Keyset cursor support for downloads, top, and newest sorts (DESC and ASC) in tests
        if (sql.includes('(p.downloads < ? OR (p.downloads = ? AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))))')) {
          const cursorDownloads = Number(bound[idx]);
          const cursorCreated = String(bound[idx + 2]);
          const cursorId = String(bound[idx + 4]);
          rows = rows.filter(
            (p) =>
              p.downloads < cursorDownloads ||
              (p.downloads === cursorDownloads &&
                (p.created_at < cursorCreated ||
                  (p.created_at === cursorCreated && p.id < cursorId))),
          );
        } else if (sql.includes('(p.downloads > ? OR (p.downloads = ? AND (p.created_at > ? OR (p.created_at = ? AND p.id > ?))))')) {
          const cursorDownloads = Number(bound[idx]);
          const cursorCreated = String(bound[idx + 2]);
          const cursorId = String(bound[idx + 4]);
          rows = rows.filter(
            (p) =>
              p.downloads > cursorDownloads ||
              (p.downloads === cursorDownloads &&
                (p.created_at > cursorCreated ||
                  (p.created_at === cursorCreated && p.id > cursorId))),
          );
        } else if (sql.includes('(p.score < ? OR (p.score = ? AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))))')) {
          const cursorScore = Number(bound[idx]);
          const cursorCreated = String(bound[idx + 2]);
          const cursorId = String(bound[idx + 4]);
          rows = rows.filter(
            (p) =>
              p.score < cursorScore ||
              (p.score === cursorScore &&
                (p.created_at < cursorCreated ||
                  (p.created_at === cursorCreated && p.id < cursorId))),
          );
        } else if (sql.includes('(p.score > ? OR (p.score = ? AND (p.created_at > ? OR (p.created_at = ? AND p.id > ?))))')) {
          const cursorScore = Number(bound[idx]);
          const cursorCreated = String(bound[idx + 2]);
          const cursorId = String(bound[idx + 4]);
          rows = rows.filter(
            (p) =>
              p.score > cursorScore ||
              (p.score === cursorScore &&
                (p.created_at > cursorCreated ||
                  (p.created_at === cursorCreated && p.id > cursorId))),
          );
        } else if (sql.includes('(p.created_at < ? OR (p.created_at = ? AND p.id < ?))')) {
          const cursorCreated = String(bound[idx]);
          const cursorId = String(bound[idx + 2]);
          rows = rows.filter(
            (p) =>
              p.created_at < cursorCreated ||
              (p.created_at === cursorCreated && p.id < cursorId),
          );
        } else if (sql.includes('(p.created_at > ? OR (p.created_at = ? AND p.id > ?))')) {
          const cursorCreated = String(bound[idx]);
          const cursorId = String(bound[idx + 2]);
          rows = rows.filter(
            (p) =>
              p.created_at > cursorCreated ||
              (p.created_at === cursorCreated && p.id > cursorId),
          );
        }

        const sliced = rows.slice(offset, offset + limit).map((p) => ({
          ...p,
          user_vote: steamId ? (votes.get(`${p.id}:${steamId}`) ?? null) : null,
        }));
        return { results: sliced };
      }

      if (sql === 'SELECT score FROM packs WHERE id = ?') {
        const row = packs.get(String(bound[0]));
        return { results: row ? [{ score: row.score }] : [] };
      }

      return { results: [] };
    };

    const executeFirst = () => {
      sqlQueries.push({ sql, bound: [...bound] });
      if (sql.startsWith('SELECT r2_key, steam_id, claim_token_hash FROM packs WHERE id = ? AND published = 0')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 0 || !isWithinSevenDays(row.created_at)) return null;
        return {
          r2_key: row.r2_key,
          steam_id: row.steam_id,
          claim_token_hash: row.claim_token_hash ?? null,
        };
      }
      if (sql.startsWith('SELECT r2_key FROM packs WHERE id = ? AND published = 0')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 0 || !isWithinSevenDays(row.created_at)) return null;
        return { r2_key: row.r2_key };
      }
      if (sql.startsWith('SELECT r2_key, clip_counts FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { r2_key: row.r2_key, clip_counts: row.clip_counts };
      }
      if (sql.startsWith('SELECT r2_key FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { r2_key: row.r2_key };
      }
      if (sql.startsWith('SELECT steam_id, r2_key, clip_counts FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { steam_id: row.steam_id, r2_key: row.r2_key, clip_counts: row.clip_counts };
      }
      if (sql.startsWith('SELECT steam_id, r2_key FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { steam_id: row.steam_id, r2_key: row.r2_key };
      }
      if (sql.startsWith('SELECT id FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { id: row.id };
      }
      if (sql.startsWith('SELECT p.*, v.vote as user_vote FROM packs p')) {
        const steamId = String(bound[0]);
        const row = packs.get(String(bound[1]));
        if (!row) return null;
        return { ...row, user_vote: votes.get(`${row.id}:${steamId}`) ?? null };
      }
      if (sql.startsWith('SELECT COUNT(*) as total FROM packs p')) {
        let idx = 0;
        let rows = [...packs.values()].filter((p) => p.published === 1);
        if (sql.includes('LIKE ?')) idx += 4;
        if (sql.includes('p.gender = ?')) {
          const g = String(bound[idx++]);
          rows = rows.filter((p) => p.gender === g);
        }
        const minScore = Number(bound[idx++] ?? 0);
        rows = rows.filter((p) => p.score >= minScore);
        if (sql.includes('p.steam_id = ?')) {
          const author = String(bound[idx++]);
          rows = rows.filter((p) => p.steam_id === author);
        }
        const jsonMatches = [...sql.matchAll(/json_extract\(p\.clip_counts, '\$\.([A-Za-z]+)'\)/g)];
        for (const m of jsonMatches) {
          const action = m[1];
          const minCount = Number(bound[idx++]);
          rows = rows.filter((p) => {
            try {
              const counts = JSON.parse(p.clip_counts) as Record<string, number>;
              return (counts[action] ?? 0) >= minCount;
            } catch {
              return false;
            }
          });
        }
        return { total: rows.length };
      }
      if (sql.startsWith('INSERT INTO download_events')) {
        const [packId, clientHash, expiresAt, nowIso] = bound.map(String);
        const key = `${packId}:${clientHash}`;
        const existingExpiry = downloadEvents.get(key);
        if (existingExpiry === undefined || existingExpiry <= nowIso) {
          downloadEvents.set(key, expiresAt);
          return { counted: 1 };
        }
        return null;
      }
      if (sql.startsWith('SELECT COALESCE(SUM(vote), 0) as score FROM votes')) {
        const packId = String(bound[0]);
        let score = 0;
        for (const [k, v] of votes) {
          if (k.startsWith(`${packId}:`)) score += v;
        }
        return { score };
      }
      return null;
    };

    const executeRun = () => {
      sqlQueries.push({ sql, bound: [...bound] });
      if (sql.startsWith('INSERT INTO packs')) {
        if (failNextPackInsert) {
          failNextPackInsert = false;
          throw new Error('D1 insert failure');
        }
        const [id, name, author, gender, description, clipCounts, createdAt, steamId, r2Key, claimTokenHash] = bound;
        packs.set(String(id), {
          id: String(id),
          name: String(name),
          author: String(author),
          gender: String(gender),
          description: String(description),
          clip_counts: String(clipCounts),
          created_at: String(createdAt),
          downloads: 0,
          score: 0,
          steam_id: steamId === null || steamId === undefined ? null : String(steamId),
          steam_name: null,
          steam_avatar: null,
          r2_key: String(r2Key),
          published: 0,
          claim_token_hash: claimTokenHash === null || claimTokenHash === undefined ? null : String(claimTokenHash),
        });
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT INTO openid_nonces')) {
        const [nonce, expiresAt] = bound;
        const key = String(nonce);
        if (openidNonces.has(key)) {
          throw new Error('UNIQUE constraint failed: openid_nonces.nonce');
        }
        openidNonces.set(key, String(expiresAt));
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('UPDATE packs SET published = 1')) {
        const [r2Key, steamId, steamName, steamAvatar, id] = bound;
        const row = packs.get(String(id));
        if (forcePublishZeroChanges || !row || row.published !== 0) {
          return { success: true, meta: { changes: 0 } };
        }
        row.published = 1;
        row.score = 1;
        row.r2_key = String(r2Key);
        row.steam_id = String(steamId);
        row.steam_name = String(steamName);
        row.steam_avatar = String(steamAvatar);
        row.claim_token_hash = null;
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('UPDATE packs SET downloads = downloads + 1')) {
        const row = packs.get(String(bound[0]));
        if (row) row.downloads += 1;
        return { success: true, meta: { changes: row ? 1 : 0 } };
      }
      if (sql.startsWith('UPDATE packs SET score = (SELECT COALESCE(SUM(vote), 0)')) {
        const packId = String(bound[0]);
        let score = 0;
        for (const [k, v] of votes) {
          if (k.startsWith(`${packId}:`)) score += v;
        }
        const row = packs.get(packId);
        if (row) row.score = score;
        return { success: true, meta: { changes: row ? 1 : 0 } };
      }
      if (sql.startsWith('UPDATE packs SET score = ?')) {
        const row = packs.get(String(bound[1]));
        if (row) row.score = Number(bound[0]);
        return { success: true, meta: { changes: row ? 1 : 0 } };
      }
      if (sql.startsWith('DELETE FROM packs WHERE id = ?')) {
        const id = String(bound[0]);
        const existed = packs.delete(id);
        for (const k of [...votes.keys()]) {
          if (k.startsWith(`${id}:`)) votes.delete(k);
        }
        return { success: true, meta: { changes: existed ? 1 : 0 } };
      }
      if (sql.startsWith('INSERT OR REPLACE INTO votes')) {
        if (bound.length === 2) {
          votes.set(`${bound[0]}:${bound[1]}`, 1);
        } else {
          votes.set(`${bound[0]}:${bound[1]}`, Number(bound[2]));
        }
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('DELETE FROM votes')) {
        votes.delete(`${bound[0]}:${bound[1]}`);
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    };

    const stmt: MockStatement = {
      sql,
      bound,
      bind: (...args: unknown[]) => makeStatement(rawSql, args),
      all: async () => executeAll(),
      first: async () => executeFirst(),
      run: async () => executeRun(),
    };
    return stmt;
  };

  const env: Env = {
    DB: {
      prepare: (sql: string) => makeStatement(sql),
      batch: async (stmts: MockStatement[]) => {
        batchCallCount += 1;
        const results = [];
        for (const stmt of stmts) {
          if (stmt.sql.startsWith('SELECT')) {
            const res = await stmt.all();
            results.push({ success: true, results: res.results });
          } else {
            const res = await stmt.run();
            results.push({ success: res.success, results: [], meta: res.meta });
          }
        }
        return results;
      },
    } as unknown as D1Database,
    PACKS_BUCKET: {
      put: async (key: string, value: ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>, opts?: R2PutOptions) => {
        const bytes =
          value instanceof ReadableStream
            ? new Uint8Array(await new Response(value).arrayBuffer())
            : value instanceof Uint8Array
              ? value.slice()
              : new Uint8Array(value.slice(0));
        r2.set(key, {
          bytes,
          httpMetadata: opts?.httpMetadata as R2HTTPMetadata | undefined,
          customMetadata: opts?.customMetadata,
        });
      },
      get: async (key: string) => {
        r2GetCount++;
        const item = r2.get(key);
        if (!item) return null;
        return {
          size: item.sizeOverride ?? item.bytes.byteLength,
          body: toReadableStream(item.bytes),
          arrayBuffer: async () => item.bytes.slice().buffer,
          httpMetadata: item.httpMetadata,
          customMetadata: item.customMetadata,
        };
      },
      delete: async (keys: string | string[]) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          r2Deletes.push(k);
          r2.delete(k);
        }
      },
    } as unknown as R2Bucket,
    JWT_SECRET: TEST_SECRET,
    STEAM_API_KEY: '',
    SITE_ORIGIN: 'https://mewvoice.com',
    ...overrides,
  };

  return {
    env,
    packs,
    votes,
    openidNonces,
    downloadEvents,
    r2,
    sqlQueries,
    r2Deletes,
    setFailNextPackInsert: (v: boolean) => { failNextPackInsert = v; },
    setForcePublishZeroChanges: (v: boolean) => { forcePublishZeroChanges = v; },
    getBatchCallCount: () => batchCallCount,
    getR2GetCount: () => r2GetCount,
  };
}

function createMockCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => {
      pending.push(p);
    },
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    flush: async () => {
      await Promise.all(pending.splice(0, pending.length));
    },
  };
}

function buildForm(name: string, opts: { gender?: string; clipCount?: number } = {}): FormData {
  const fd = new FormData();
  fd.append('name', name);
  fd.append('author', 'Tester');
  fd.append('gender', opts.gender ?? 'male');
  fd.append('description', 'Integration test pack');
  const count = opts.clipCount ?? 1;
  for (let i = 0; i < count; i++) {
    fd.append('clips', makeValidWavBlob(0.1), `normal${i + 1}.wav`);
    fd.append('clip_actions', 'Normal');
  }
  return fd;
}

describe('worker HTTP routes integration', () => {
  const originalCaches = (globalThis as unknown as { caches?: unknown }).caches;
  const cacheStore = new Map<string, Response>();
  const cachePutKeys: string[] = [];
  const cacheDeleteKeys: string[] = [];

  beforeAll(() => {
    (globalThis as unknown as { caches: unknown }).caches = {
      default: {
        match: async (req: Request | string) => {
          const key = typeof req === 'string' ? req : req.url;
          const hit = cacheStore.get(key);
          return hit ? hit.clone() : undefined;
        },
        put: async (req: Request | string, res: Response) => {
          const key = typeof req === 'string' ? req : req.url;
          cachePutKeys.push(key);
          cacheStore.set(key, res.clone());
        },
        delete: async (req: Request | string) => {
          const key = typeof req === 'string' ? req : req.url;
          cacheDeleteKeys.push(key);
          return cacheStore.delete(key);
        },
      },
    };
  });

  afterAll(() => {
    (globalThis as unknown as { caches?: unknown }).caches = originalCaches;
  });

  beforeEach(() => {
    resetRateLimits();
    cacheStore.clear();
    cachePutKeys.length = 0;
    cacheDeleteKeys.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves /api/health with hardened security headers including CSP and HSTS on HTTPS', async () => {
    const { env } = createMockEnv();
    const { ctx } = createMockCtx();
    const res = await app.fetch(new Request('https://mewvoice.com/api/health'), env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', version: '1.0.0' });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');

    // Local HTTP dev omits HSTS
    const { env: devEnv } = createMockEnv({ SITE_ORIGIN: 'http://localhost:5173' });
    const devRes = await app.fetch(new Request('http://localhost:8787/api/health'), devEnv, ctx);
    expect(devRes.headers.get('Strict-Transport-Security')).toBeNull();
  });

  it('gates localhost CORS origin on non-HTTPS SITE_ORIGIN and exposes required headers', async () => {
    const { env: prodEnv } = createMockEnv({ SITE_ORIGIN: 'https://mewvoice.com' });
    const { ctx } = createMockCtx();

    const blockedCors = await app.fetch(
      new Request('https://mewvoice.com/api/health', {
        headers: { Origin: 'http://localhost:5173' },
      }),
      prodEnv,
      ctx,
    );
    expect(blockedCors.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const allowedProd = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://mewvoice.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-Requested-With, X-Build-Token',
        },
      }),
      prodEnv,
      ctx,
    );
    expect(allowedProd.headers.get('Access-Control-Allow-Origin')).toBe('https://mewvoice.com');
    const allowHeaders = allowedProd.headers.get('Access-Control-Allow-Headers') || '';
    expect(allowHeaders).toContain('X-Requested-With');
    expect(allowHeaders).toContain('X-Build-Token');

    const { env: devEnv } = createMockEnv({ SITE_ORIGIN: 'http://localhost:5173' });
    const allowedLocal = await app.fetch(
      new Request('http://localhost:8787/api/health', {
        headers: { Origin: 'http://localhost:3000' },
      }),
      devEnv,
      ctx,
    );
    expect(allowedLocal.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:3000');
  });

  it('enforces CSRF protections (Origin, Sec-Fetch-Site, X-Requested-With) on mutating routes', async () => {
    const { env } = createMockEnv();
    const { ctx } = createMockCtx();
    const token = await createJwtToken(
      { steam_id: '76561198000000001', persona_name: 'Owner', avatar_url: '' },
      TEST_SECRET,
    );

    // Foreign Origin rejected on mutating route
    const badOrigin = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'CF-Connecting-IP': '10.0.1.1' },
        body: buildForm('Bad Origin'),
      }),
      env,
      ctx,
    );
    expect(badOrigin.status).toBe(403);

    // Cross-site Sec-Fetch-Site rejected
    const crossSite = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site', 'CF-Connecting-IP': '10.0.1.2' },
        body: buildForm('Cross Site'),
      }),
      env,
      ctx,
    );
    expect(crossSite.status).toBe(403);

    // Authenticated mutating routes require X-Requested-With: fetch
    const noXrwLogout = await app.fetch(
      new Request('https://mewvoice.com/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: `${HOST_COOKIE_NAME}=${token}` },
      }),
      env,
      ctx,
    );
    expect(noXrwLogout.status).toBe(403);
    expect(noXrwLogout.headers.get('Cache-Control')).toBe('private, no-store');

    const noXrwPublish = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/abc/publish', {
        method: 'POST',
        headers: { Cookie: `${HOST_COOKIE_NAME}=${token}` },
      }),
      env,
      ctx,
    );
    expect(noXrwPublish.status).toBe(403);

    const noXrwVote = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/abc/vote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${HOST_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ vote: 1 }),
      }),
      env,
      ctx,
    );
    expect(noXrwVote.status).toBe(403);

    const noXrwDelete = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/abc', {
        method: 'DELETE',
        headers: { Cookie: `${HOST_COOKIE_NAME}=${token}` },
      }),
      env,
      ctx,
    );
    expect(noXrwDelete.status).toBe(403);
  });

  it('handles full build -> download -> publish -> list cursor -> vote -> preview -> download-published -> delete lifecycle', async () => {
    const { env, packs, r2, getBatchCallCount } = createMockEnv();
    const { ctx, flush } = createMockCtx();
    const ownerToken = await createJwtToken(
      { steam_id: '76561198000000001', persona_name: 'OwnerCat', avatar_url: '' },
      TEST_SECRET,
    );
    const otherToken = await createJwtToken(
      { steam_id: '76561198000000002', persona_name: 'OtherCat', avatar_url: '' },
      TEST_SECRET,
    );

    // 1. Build pack 1 (anonymous build receives full UUID buildId and 256-bit claimToken)
    const buildRes1 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
        body: buildForm('Pack One With A Very Long Valid Pack Name 123456'),
      }),
      env,
      ctx,
    );
    expect(buildRes1.status).toBe(200);
    const build1 = (await buildRes1.json()) as {
      id: string;
      packName: string;
      sha256: string;
      downloadUrl: string;
      claimToken: string;
    };
    expect(build1.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(build1.packName.length).toBeLessThanOrEqual(64);
    expect(build1.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(build1.claimToken).toMatch(/^[0-9a-f]{64}$/);
    expect(packs.get(build1.id)?.claim_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(packs.get(build1.id)?.claim_token_hash).not.toBe(build1.claimToken);

    // 2. Download unpublished build: verify SHA-256 header + bytes + private, no-store
    const dlRes = await app.fetch(
      new Request(`https://mewvoice.com${build1.downloadUrl}`, {
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
      }),
      env,
      ctx,
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('X-MewVoice-SHA256')).toBe(build1.sha256);
    expect(dlRes.headers.get('Cache-Control')).toBe('private, no-store');
    const dlBytes = await dlRes.arrayBuffer();
    expect(await sha256Hex(dlBytes)).toBe(build1.sha256);

    // 3. Publish requires auth (401 when X-Requested-With present but no cookie)
    const unauthPub = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/publish`, {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch', 'CF-Connecting-IP': '10.0.0.1' },
      }),
      env,
      ctx,
    );
    expect(unauthPub.status).toBe(401);

    // 3b. Publish rejects logged-in user without valid claimToken (HIGH-01)
    const stolenPub = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/publish`, {
        method: 'POST',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
          'X-Requested-With': 'fetch',
          'X-Build-Token': 'wrong-token',
          'CF-Connecting-IP': '10.0.0.2',
        },
      }),
      env,
      ctx,
    );
    expect(stolenPub.status).toBe(403);

    // 4. Publish with valid X-Build-Token succeeds, clears claim_token_hash, deletes builds/
    const pubRes1 = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/publish`, {
        method: 'POST',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
          'X-Requested-With': 'fetch',
          'X-Build-Token': build1.claimToken,
          'CF-Connecting-IP': '10.0.0.1',
        },
      }),
      env,
      ctx,
    );
    expect(pubRes1.status).toBe(200);
    expect(r2.has(`builds/${build1.id}.zip`)).toBe(false);
    expect(r2.get(`library/${build1.id}.zip`)?.customMetadata?.sha256).toBe(build1.sha256);
    expect(packs.get(build1.id)?.claim_token_hash).toBeNull();

    // Unpublished download route redirects once pack is published
    const oldDlAfterPublish = await app.fetch(
      new Request(`https://mewvoice.com${build1.downloadUrl}`, {
        redirect: 'manual',
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
      }),
      env,
      ctx,
    );
    expect(oldDlAfterPublish.status).toBe(302);
    expect(oldDlAfterPublish.headers.get('Location')).toBe(`/api/voicepacks/${build1.id}/download-published`);

    // Unknown build ID still returns 404
    const missingDl = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/doesnotexist/download', {
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
      }),
      env,
      ctx,
    );
    expect(missingDl.status).toBe(404);

    // Build pack 2 while logged in -> creator steam_id can publish even without X-Build-Token
    const buildRes2 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '10.0.0.2',
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
        },
        body: buildForm('Pack Two'),
      }),
      env,
      ctx,
    );
    const build2 = (await buildRes2.json()) as { id: string };
    expect(packs.get(build2.id)?.steam_id).toBe('76561198000000001');

    // Distinct created_at timestamps (both within last 7 days)
    const now = Date.now();
    packs.get(build1.id)!.created_at = new Date(now - 2 * 60_000).toISOString();
    packs.get(build2.id)!.created_at = new Date(now - 60_000).toISOString();

    const pubRes2 = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build2.id}/publish`, {
        method: 'POST',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
          'X-Requested-With': 'fetch',
          'CF-Connecting-IP': '10.0.0.2',
        },
      }),
      env,
      ctx,
    );
    expect(pubRes2.status).toBe(200);

    // 5. Keyset cursor pagination across 2 pages of limit=1
    const page1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?limit=1&sort=newest', {
        headers: { 'CF-Connecting-IP': '10.0.0.3' },
      }),
      env,
      ctx,
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as { packs: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(page1.packs.map((p) => p.id)).toEqual([build2.id]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks?limit=1&sort=newest&cursor=${encodeURIComponent(page1.nextCursor!)}`, {
        headers: { 'CF-Connecting-IP': '10.0.0.3' },
      }),
      env,
      ctx,
    );
    const page2 = (await page2Res.json()) as { packs: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(page2.packs.map((p) => p.id)).toEqual([build1.id]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    // 6. Download published pack increments downloads and sends SHA-256 header
    const pubDlRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/download-published`, {
        headers: { 'CF-Connecting-IP': '10.0.0.3' },
      }),
      env,
      ctx,
    );
    expect(pubDlRes.status).toBe(200);
    expect(pubDlRes.headers.get('X-MewVoice-SHA256')).toBe(build1.sha256);
    expect(packs.get(build1.id)?.downloads).toBe(1);

    // 7. Voting validates auth, Content-Type, JSON object shape, and updates atomically via DB.batch
    const unauthVote = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ vote: 1 }),
      }),
      env,
      ctx,
    );
    expect(unauthVote.status).toBe(401);

    const badCtVote = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
        },
        body: '{"vote":1}',
      }),
      env,
      ctx,
    );
    expect(badCtVote.status).toBe(415);

    const badJsonVote = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
        },
        body: 'not-json{',
      }),
      env,
      ctx,
    );
    expect(badJsonVote.status).toBe(400);

    const nullBodyVote = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
        },
        body: 'null',
      }),
      env,
      ctx,
    );
    expect(nullBodyVote.status).toBe(400);

    const voteDown = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
        },
        body: JSON.stringify({ vote: -1 }),
      }),
      env,
      ctx,
    );
    expect(voteDown.status).toBe(200);
    expect(await voteDown.json()).toEqual({ score: 0, userVote: -1 });
    expect(getBatchCallCount()).toBe(1);

    const voteClear = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
        },
        body: JSON.stringify({ vote: 0 }),
      }),
      env,
      ctx,
    );
    expect(await voteClear.json()).toEqual({ score: 1, userVote: 0 });
    expect(getBatchCallCount()).toBe(2);

    // 8. Preview normalizes cache key (ignoring _t) and DELETE evicts preview cache keys
    const prevRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=normal&_t=99999&junk=1`, {
        headers: { Origin: 'https://mewvoice.com', 'CF-Connecting-IP': '10.0.0.4' },
      }),
      env,
      ctx,
    );
    expect(prevRes.status).toBe(200);
    expect(prevRes.headers.get('Content-Type')).toBe('audio/wav');
    await flush();
    expect(cachePutKeys).toContain(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=Normal`);
    // Cached preview must NOT contain Access-Control-Allow-Origin
    const cachedPreview = cacheStore.get(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=Normal`);
    expect(cachedPreview?.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Invalid preview action rejected with 400
    const badActionPrev = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=NotAnAction`, {
        headers: { 'CF-Connecting-IP': '10.0.0.4' },
      }),
      env,
      ctx,
    );
    expect(badActionPrev.status).toBe(400);

    // 9. Delete enforces ownership, removes D1 + R2, and evicts preview cache keys
    const forbidDel = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${otherToken}`,
          'X-Requested-With': 'fetch',
        },
      }),
      env,
      ctx,
    );
    expect(forbidDel.status).toBe(403);

    const okDel = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
          'X-Requested-With': 'fetch',
        },
      }),
      env,
      ctx,
    );
    expect(okDel.status).toBe(200);
    await flush();
    expect(packs.has(build1.id)).toBe(false);
    expect(r2.has(`library/${build1.id}.zip`)).toBe(false);
    expect(cacheDeleteKeys).toContain(`https://mewvoice.com/api/voicepacks/${build1.id}/preview`);
    expect(cacheDeleteKeys).toContain(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=Normal`);
    expect(cacheStore.has(`https://mewvoice.com/api/voicepacks/${build1.id}/preview?action=Normal`)).toBe(false);
  });

  it('supports JSON { claimToken } publish, rejects expired builds, and returns 409 on publish race without deleting build', async () => {
    const { env, packs, r2, votes, setForcePublishZeroChanges } = createMockEnv();
    const { ctx } = createMockCtx();
    const token = await createJwtToken(
      { steam_id: '76561198000000001', persona_name: 'Owner', avatar_url: '' },
      TEST_SECRET,
    );

    // Build A: publish via JSON body { claimToken }
    const b1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.1.0.1' },
        body: buildForm('JSON Claim Pack'),
      }),
      env,
      ctx,
    );
    const b1 = (await b1Res.json()) as { id: string; claimToken: string };
    const pubJsonRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${b1.id}/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: `${HOST_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ claimToken: b1.claimToken }),
      }),
      env,
      ctx,
    );
    expect(pubJsonRes.status).toBe(200);

    // Build B: expired (> 7 days old) cannot be published (404)
    const b2Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.1.0.2' },
        body: buildForm('Expired Pack'),
      }),
      env,
      ctx,
    );
    const b2 = (await b2Res.json()) as { id: string; claimToken: string };
    packs.get(b2.id)!.created_at = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const pubExpired = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${b2.id}/publish`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          'X-Build-Token': b2.claimToken,
          Cookie: `${HOST_COOKIE_NAME}=${token}`,
        },
      }),
      env,
      ctx,
    );
    expect(pubExpired.status).toBe(404);

    // Build C: concurrent publish race (UPDATE changes === 0) returns 409 without deleting builds/ or voting
    const b3Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.1.0.3' },
        body: buildForm('Race Pack'),
      }),
      env,
      ctx,
    );
    const b3 = (await b3Res.json()) as { id: string; claimToken: string };
    setForcePublishZeroChanges(true);
    const raceRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${b3.id}/publish`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          'X-Build-Token': b3.claimToken,
          Cookie: `${HOST_COOKIE_NAME}=${token}`,
        },
      }),
      env,
      ctx,
    );
    expect(raceRes.status).toBe(409);
    expect(r2.has(`builds/${b3.id}.zip`)).toBe(true);
    expect(votes.has(`${b3.id}:76561198000000001`)).toBe(false);
  });

  it('enforces streamed 50 MB upload cap, strict gender/string validation, clip cap, and R2 rollback on D1 failure', async () => {
    const { env, r2, setFailNextPackInsert } = createMockEnv();
    const { ctx } = createMockCtx();

    // 1. Streamed >50 MB upload with spoofed small Content-Length header returns 413
    const chunk = new Uint8Array(1024 * 1024); // 1 MB chunk reused
    let sent = 0;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= MAX_UPLOAD_BYTES + 1024 * 1024) {
          controller.close();
          return;
        }
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const bigRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: {
          'Content-Type': 'multipart/form-data; boundary=----test',
          'Content-Length': '128',
          'CF-Connecting-IP': '10.2.0.1',
        },
        body: hugeStream,
        // @ts-expect-error Node undici Request requires duplex for ReadableStream bodies
        duplex: 'half',
      }),
      env,
      ctx,
    );
    expect(bigRes.status).toBe(413);
    expect(r2.size).toBe(0);

    // 1b. Total WAV bytes > 40 MiB (even under 50 MiB HTTP body) returns 413
    const fdHugeWavs = new FormData();
    fdHugeWavs.append('name', 'Huge Wavs');
    fdHugeWavs.append('gender', 'male');
    const nineSecWav = makeValidWavBlob(9.5); // 837,944 B each; 51 clips = 42.7 MB (> 40 MiB, < 50 MiB)
    for (let i = 0; i < 51; i++) {
      fdHugeWavs.append('clips', nineSecWav, `normal${i + 1}.wav`);
      fdHugeWavs.append('clip_actions', 'Normal');
    }
    const hugeWavsRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.2.0.6' },
        body: fdHugeWavs,
      }),
      env,
      ctx,
    );
    expect(hugeWavsRes.status).toBe(413);
    expect(r2.size).toBe(0);

    // 2. Invalid gender rejected with 400 BEFORE R2 upload
    const badGenderRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.2.0.2' },
        body: buildForm('Bad Gender', { gender: 'nonbinary' }),
      }),
      env,
      ctx,
    );
    expect(badGenderRes.status).toBe(400);
    expect(r2.size).toBe(0);

    // 3. File passed for string field rejected with 400 BEFORE R2 upload
    const fdBadField = new FormData();
    fdBadField.append('name', new Blob(['x']), 'name.txt');
    fdBadField.append('gender', 'male');
    fdBadField.append('clips', makeValidWavBlob(0.1), 'normal1.wav');
    fdBadField.append('clip_actions', 'Normal');
    const badFieldRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.2.0.3' },
        body: fdBadField,
      }),
      env,
      ctx,
    );
    expect(badFieldRes.status).toBe(400);
    expect(r2.size).toBe(0);

    // 4. >100 clips rejected with 400
    const tooManyClipsRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.2.0.4' },
        body: buildForm('Too Many Clips', { clipCount: 101 }),
      }),
      env,
      ctx,
    );
    expect(tooManyClipsRes.status).toBe(400);
    expect(r2.size).toBe(0);

    // 5. D1 INSERT failure deletes uploaded R2 object
    setFailNextPackInsert(true);
    const d1FailRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.2.0.5' },
        body: buildForm('D1 Fail Pack'),
      }),
      env,
      ctx,
    );
    expect(d1FailRes.status).toBe(500);
    expect(r2.size).toBe(0);
  });

  it('computes and backfills X-MewVoice-SHA256 for legacy R2 objects missing sha256 customMetadata', async () => {
    const { env, packs, r2 } = createMockEnv();
    const { ctx, flush } = createMockCtx();
    const legacyBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4, 5, 6]);
    const expectedSha = await sha256Hex(legacyBytes.buffer);

    // Legacy unpublished build without customMetadata.sha256
    packs.set('legacybuild1', {
      id: 'legacybuild1',
      name: 'Legacy Build',
      author: 'Old',
      gender: 'male',
      description: '',
      clip_counts: '{"Normal":1}',
      created_at: new Date().toISOString(),
      downloads: 0,
      score: 0,
      steam_id: null,
      steam_name: null,
      steam_avatar: null,
      r2_key: 'builds/legacybuild1.zip',
      published: 0,
    });
    r2.set('builds/legacybuild1.zip', {
      bytes: legacyBytes,
      httpMetadata: { contentType: 'application/zip' },
    });

    const dlBuild = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/legacybuild1/download', {
        headers: { 'CF-Connecting-IP': '10.3.0.1' },
      }),
      env,
      ctx,
    );
    expect(dlBuild.status).toBe(200);
    expect(dlBuild.headers.get('X-MewVoice-SHA256')).toBe(expectedSha);
    expect(dlBuild.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await sha256Hex(await dlBuild.arrayBuffer())).toBe(expectedSha);
    await flush();
    expect(r2.get('builds/legacybuild1.zip')?.customMetadata?.sha256).toBe(expectedSha);

    // Legacy published pack without customMetadata.sha256
    packs.set('legacypub1', {
      id: 'legacypub1',
      name: 'Legacy Published',
      author: 'Old',
      gender: 'female',
      description: '',
      clip_counts: '{"Normal":1}',
      created_at: new Date().toISOString(),
      downloads: 0,
      score: 1,
      steam_id: '76561198000000001',
      steam_name: 'OldUser',
      steam_avatar: '',
      r2_key: 'library/legacypub1.zip',
      published: 1,
    });
    r2.set('library/legacypub1.zip', {
      bytes: legacyBytes,
      httpMetadata: { contentType: 'application/zip' },
    });

    const dlPub = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/legacypub1/download-published', {
        headers: { 'CF-Connecting-IP': '10.3.0.1' },
      }),
      env,
      ctx,
    );
    expect(dlPub.status).toBe(200);
    expect(dlPub.headers.get('X-MewVoice-SHA256')).toBe(expectedSha);
    await flush();
    expect(r2.get('library/legacypub1.zip')?.customMetadata?.sha256).toBe(expectedSha);
  });

  it('normalizes GET / cache keys, strips CORS headers from cache, respects CACHE_TTL_SECONDS=0, and escapes LIKE wildcards', async () => {
    const { env, sqlQueries } = createMockEnv();
    const { ctx, flush } = createMockCtx();

    // Request with unknown cache-busting params and Origin header
    const res1 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=top&_t=111&unknown=abc', {
        headers: { Origin: 'https://mewvoice.com', 'CF-Connecting-IP': '10.4.0.1' },
      }),
      env,
      ctx,
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('Access-Control-Allow-Origin')).toBe('https://mewvoice.com');
    await flush();

    const expectedKey = 'https://mewvoice.com/api/voicepacks?offset=0&limit=20&sort=top&gender=all&minScore=0';
    expect(cachePutKeys).toEqual([expectedKey]);
    expect(cacheStore.get(expectedKey)?.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Second request with different _t hits the SAME normalized cache entry and gets fresh CORS header
    const queriesBeforeHit = sqlQueries.length;
    const res2 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=top&_t=222', {
        headers: { Origin: 'https://mewvoice.com', 'CF-Connecting-IP': '10.4.0.1' },
      }),
      env,
      ctx,
    );
    expect(res2.status).toBe(200);
    expect(res2.headers.get('Access-Control-Allow-Origin')).toBe('https://mewvoice.com');
    expect(sqlQueries.length).toBe(queriesBeforeHit);

    // CACHE_TTL_SECONDS='0' disables caching completely
    const { env: noCacheEnv } = createMockEnv({ CACHE_TTL_SECONDS: '0' });
    cachePutKeys.length = 0;
    const resNoCache = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=newest', {
        headers: { 'CF-Connecting-IP': '10.4.0.2' },
      }),
      noCacheEnv,
      ctx,
    );
    expect(resNoCache.status).toBe(200);
    expect(resNoCache.headers.get('Cache-Control')).toBe('no-store');
    await flush();
    expect(cachePutKeys).toHaveLength(0);

    // Escapes %, _, and \ in LIKE ? ESCAPE '\'
    const resSearch = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?q=' + encodeURIComponent('100%_cat\\meow'), {
        headers: { 'CF-Connecting-IP': '10.4.0.3' },
      }),
      env,
      ctx,
    );
    expect(resSearch.status).toBe(200);
    const likeQuery = sqlQueries.find((entry) => entry.sql.includes("ESCAPE '\\'"));
    expect(likeQuery).toBeDefined();
    expect(likeQuery?.bound).toContain('%100\\%\\_cat\\\\meow%');
  });

  it('enforces Steam OpenID login CSRF state cookie, single-use nonce replay protection, and restricted DEV_STEAM_ID bypass', async () => {
    const { env, openidNonces } = createMockEnv();
    const { ctx } = createMockCtx();

    // 1. /steam/login sets mewvoice_oauth_state cookie and appends ?state= to openid.return_to
    const loginRes = await app.fetch(
      new Request('https://mewvoice.com/api/auth/steam/login', {
        headers: { 'CF-Connecting-IP': '10.5.0.1' },
      }),
      env,
      ctx,
    );
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get('Cache-Control')).toBe('private, no-store');

    const location = new URL(loginRes.headers.get('Location')!);
    expect(`${location.origin}${location.pathname}`).toBe(STEAM_OPENID_URL);
    const returnToUrl = new URL(location.searchParams.get('openid.return_to')!);
    const state = returnToUrl.searchParams.get('state')!;
    expect(state).toMatch(/^[0-9a-f]{32}$/);

    const loginCookies = loginRes.headers.getSetCookie();
    const stateCookie = loginCookies.find((c) => c.startsWith(`mewvoice_oauth_state=${state}`));
    expect(stateCookie).toBeDefined();
    expect(stateCookie).toContain('HttpOnly');
    expect(stateCookie).toContain('SameSite=Lax');
    expect(stateCookie).toContain('Secure');
    expect(stateCookie).toContain('Path=/api/auth/steam/callback');
    expect(stateCookie).toContain('Max-Age=300');

    // 2. Callback with mismatched state fails AND deletes mewvoice_oauth_state cookie
    const badStateCb = await app.fetch(
      new Request(`https://mewvoice.com/api/auth/steam/callback?state=${state}`, {
        headers: {
          Cookie: 'mewvoice_oauth_state=ffffffffffffffffffffffffffffffff',
          'CF-Connecting-IP': '10.5.0.1',
        },
      }),
      env,
      ctx,
    );
    expect(badStateCb.status).toBe(302);
    expect(badStateCb.headers.get('Location')).toBe('https://mewvoice.com/?auth_error=1');
    expect(badStateCb.headers.getSetCookie().some((c) => c.startsWith('mewvoice_oauth_state=;') && c.includes('Max-Age=0'))).toBe(true);

    // 3. Valid callback succeeds, records nonce in D1, sets __Host-mewvoice_session
    const nowIso = `${new Date().toISOString().slice(0, 19)}Z`;
    const nonce = `${nowIso}singleUseNonce`;
    const steamId = '76561198098765432';
    const cbParams = new URLSearchParams({
      state,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.op_endpoint': STEAM_OPENID_URL,
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${steamId}`,
      'openid.identity': `https://steamcommunity.com/openid/id/${steamId}`,
      'openid.return_to': `https://mewvoice.com/api/auth/steam/callback?state=${state}`,
      'openid.response_nonce': nonce,
      'openid.assoc_handle': 'assoc-1',
      'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
      'openid.sig': 'valid-sig',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n', { status: 200 }),
    );

    const okCb = await app.fetch(
      new Request(`https://mewvoice.com/api/auth/steam/callback?${cbParams.toString()}`, {
        headers: {
          Cookie: `mewvoice_oauth_state=${state}`,
          'CF-Connecting-IP': '10.5.0.1',
        },
      }),
      env,
      ctx,
    );
    expect(okCb.status).toBe(302);
    expect(okCb.headers.get('Location')).toBe('https://mewvoice.com');
    expect(openidNonces.has(nonce)).toBe(true);
    const cbCookies = okCb.headers.getSetCookie();
    expect(cbCookies.some((c) => c.startsWith(`${HOST_COOKIE_NAME}=`) && c.includes('Secure') && c.includes('HttpOnly'))).toBe(true);

    // 4. Replaying the exact same response_nonce is rejected (CRIT-01 replay protection)
    const replayCb = await app.fetch(
      new Request(`https://mewvoice.com/api/auth/steam/callback?${cbParams.toString()}`, {
        headers: {
          Cookie: `mewvoice_oauth_state=${state}`,
          'CF-Connecting-IP': '10.5.0.1',
        },
      }),
      env,
      ctx,
    );
    expect(replayCb.status).toBe(302);
    expect(replayCb.headers.get('Location')).toBe('https://mewvoice.com/?auth_error=1');

    // 5. DEV_STEAM_ID bypass is rejected on non-localhost HTTP origins and HTTPS origins
    const { env: httpProdEnv } = createMockEnv({
      SITE_ORIGIN: 'http://mewvoice.com',
      DEV_STEAM_ID: steamId,
    });
    const noBypassHttpProd = await app.fetch(
      new Request('http://mewvoice.com/api/auth/steam/login', {
        headers: { 'CF-Connecting-IP': '10.5.0.2' },
      }),
      httpProdEnv,
      ctx,
    );
    expect(noBypassHttpProd.headers.get('Location')?.startsWith(STEAM_OPENID_URL)).toBe(true);

    // Allowed strictly on http://localhost or http://127.0.0.1
    const { env: localDevEnv } = createMockEnv({
      SITE_ORIGIN: 'http://127.0.0.1:5173',
      DEV_STEAM_ID: steamId,
    });
    const localBypass = await app.fetch(
      new Request('http://127.0.0.1:8787/api/auth/steam/login', {
        headers: { 'CF-Connecting-IP': '10.5.0.3' },
      }),
      localDevEnv,
      ctx,
    );
    expect(localBypass.status).toBe(302);
    expect(localBypass.headers.get('Location')).toBe('http://127.0.0.1:5173');
    expect(localBypass.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE_NAME}=`))).toBe(true);
  });

  it('handles /api/auth/me (__Host- cookie on HTTPS) and /api/auth/logout clearing both cookies', async () => {
    const { env } = createMockEnv();
    const { ctx } = createMockCtx();

    const anon = await app.fetch(new Request('https://mewvoice.com/api/auth/me'), env, ctx);
    expect(anon.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await anon.json()).toEqual({ user: null });

    const token = await createJwtToken(
      { steam_id: '42', persona_name: 'Mew', avatar_url: 'https://avatars.steamstatic.com/a.png' },
      TEST_SECRET,
    );

    // Legacy non-__Host- cookie is ignored on HTTPS
    const legacyIgnored = await app.fetch(
      new Request('https://mewvoice.com/api/auth/me', {
        headers: { Cookie: `${COOKIE_NAME}=${token}` },
      }),
      env,
      ctx,
    );
    expect(await legacyIgnored.json()).toEqual({ user: null });

    // __Host- cookie authenticates cleanly
    const me = await app.fetch(
      new Request('https://mewvoice.com/api/auth/me', {
        headers: { Cookie: `${HOST_COOKIE_NAME}=${token}` },
      }),
      env,
      ctx,
    );
    expect(await me.json()).toEqual({
      user: { steamId: '42', personaName: 'Mew', avatarUrl: 'https://avatars.steamstatic.com/a.png' },
    });

    // Logout deletes BOTH __Host-mewvoice_session and legacy mewvoice_session with matching flags
    const out = await app.fetch(
      new Request('https://mewvoice.com/api/auth/logout', {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch' },
      }),
      env,
      ctx,
    );
    expect(out.status).toBe(200);
    expect(out.headers.get('Cache-Control')).toBe('private, no-store');
    const cookies = out.headers.getSetCookie();
    const hostDel = cookies.find((c) => c.startsWith(`${HOST_COOKIE_NAME}=`));
    const legacyDel = cookies.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(hostDel).toContain('HttpOnly');
    expect(hostDel).toContain('SameSite=Lax');
    expect(hostDel).toContain('Secure');
    expect(hostDel).toContain('Path=/');
    expect(legacyDel).toContain('HttpOnly');
    expect(legacyDel).toContain('SameSite=Lax');
    expect(legacyDel).toContain('Secure');
    expect(legacyDel).toContain('Path=/');
  });

  it('rate-limits build, download, download-published, list, and delete routes', async () => {
    const { env } = createMockEnv();
    const { ctx } = createMockCtx();

    // Build limit = 10
    for (let i = 0; i < 10; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/build', {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '192.0.2.55' },
          body: buildForm(`RL ${i}`),
        }),
        env,
        ctx,
      );
      expect(r.status).toBe(200);
    }
    const blockedBuild = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '192.0.2.55' },
        body: buildForm('RL blocked'),
      }),
      env,
      ctx,
    );
    expect(blockedBuild.status).toBe(429);
    expect(Number(blockedBuild.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Download-build limit = 30
    for (let i = 0; i < 30; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/missing/download', {
          headers: { 'CF-Connecting-IP': '192.0.2.56' },
        }),
        env,
        ctx,
      );
      expect(r.status).toBe(404);
    }
    const blockedDl = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/missing/download', {
        headers: { 'CF-Connecting-IP': '192.0.2.56' },
      }),
      env,
      ctx,
    );
    expect(blockedDl.status).toBe(429);

    // Download-published limit = 60
    for (let i = 0; i < 60; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/missing/download-published', {
          headers: { 'CF-Connecting-IP': '192.0.2.57' },
        }),
        env,
        ctx,
      );
      expect(r.status).toBe(404);
    }
    expect(
      (await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/missing/download-published', {
          headers: { 'CF-Connecting-IP': '192.0.2.57' },
        }),
        env,
        ctx,
      )).status,
    ).toBe(429);

    // Delete limit = 30
    for (let i = 0; i < 30; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/missing', {
          method: 'DELETE',
          headers: { 'CF-Connecting-IP': '192.0.2.58', 'X-Requested-With': 'fetch' },
        }),
        env,
        ctx,
      );
      expect(r.status).toBe(401);
    }
    expect(
      (await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/missing', {
          method: 'DELETE',
          headers: { 'CF-Connecting-IP': '192.0.2.58', 'X-Requested-With': 'fetch' },
        }),
        env,
        ctx,
      )).status,
    ).toBe(429);

    // List limit = 120
    const { env: noCacheEnv } = createMockEnv({ CACHE_TTL_SECONDS: '0' });
    for (let i = 0; i < 120; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks', {
          headers: { 'CF-Connecting-IP': '192.0.2.59' },
        }),
        noCacheEnv,
        ctx,
      );
      expect(r.status).toBe(200);
    }
    expect(
      (await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks', {
          headers: { 'CF-Connecting-IP': '192.0.2.59' },
        }),
        noCacheEnv,
        ctx,
      )).status,
    ).toBe(429);
  });

  it('serves deterministic indexed previews per action, normalizes cache keys, rejects out-of-range without R2 read, and evicts indexed keys on delete', async () => {
    const { env, getR2GetCount } = createMockEnv();
    const { ctx, flush } = createMockCtx();
    const ownerToken = await createJwtToken(
      { steam_id: '76561198000000099', persona_name: 'IndexedCat', avatar_url: '' },
      TEST_SECRET,
    );

    // Build pack with 2 distinct Normal clips (0.10s vs 0.15s) and 1 Hit clip (0.12s)
    const fd = new FormData();
    fd.append('name', 'Multi Clip Cat');
    fd.append('author', 'IndexedCat');
    fd.append('gender', 'female');
    fd.append('description', 'Tests indexed per-action previews');
    const wavNormal0 = makeValidWavBlob(0.1);
    const wavNormal1 = makeValidWavBlob(0.15);
    const wavHit0 = makeValidWavBlob(0.12);
    fd.append('clips', wavNormal0, 'normal1.wav');
    fd.append('clip_actions', 'Normal');
    fd.append('clips', wavNormal1, 'normal2.wav');
    fd.append('clip_actions', 'Normal');
    fd.append('clips', wavHit0, 'hit1.wav');
    fd.append('clip_actions', 'Hit');

    const buildRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.9.0.1' },
        body: fd,
      }),
      env,
      ctx,
    );
    expect(buildRes.status).toBe(200);
    const built = (await buildRes.json()) as { id: string; claimToken: string };

    const pubRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/publish`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          'X-Build-Token': built.claimToken,
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
          'CF-Connecting-IP': '10.9.0.1',
        },
      }),
      env,
      ctx,
    );
    expect(pubRes.status).toBe(200);

    // index without action -> 400
    const noAction = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?index=0`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(noAction.status).toBe(400);

    // Invalid index values -> 400
    for (const bad of ['-1', 'abc', '100', '1.5']) {
      const res = await app.fetch(
        new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=${bad}`, {
          headers: { 'CF-Connecting-IP': '10.9.0.2' },
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(400);
    }

    // Pin Math.random to 0 so any accidental fallback to random selection always returns index 0
    vi.spyOn(Math, 'random').mockReturnValue(0);

    // Fetch Normal index 0 and index 1 with junk query params; verify distinct clips & normalized cache keys
    const n0Res = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=normal&index=0&_t=111&junk=a`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(n0Res.status).toBe(200);
    const n0Bytes = await n0Res.arrayBuffer();
    expect(n0Bytes.byteLength).toBe(wavNormal0.size);

    const n1Res = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=NORMAL&index=1&_t=222`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(n1Res.status).toBe(200);
    const n1Bytes = await n1Res.arrayBuffer();
    expect(n1Bytes.byteLength).toBe(wavNormal1.size);
    expect(n0Bytes.byteLength).not.toBe(n1Bytes.byteLength);

    const h0Res = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Hit&index=0`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(h0Res.status).toBe(200);
    expect((await h0Res.arrayBuffer()).byteLength).toBe(wavHit0.size);

    await flush();
    expect(cachePutKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=0`);
    expect(cachePutKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=1`);
    expect(cachePutKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Hit&index=0`);

    // Out-of-range index returns 404 early from D1 clip_counts WITHOUT reading R2
    const r2Before = getR2GetCount();
    const oobNormal = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=2`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(oobNormal.status).toBe(404);
    const oobSing = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Sing&index=0`, {
        headers: { 'CF-Connecting-IP': '10.9.0.2' },
      }),
      env,
      ctx,
    );
    expect(oobSing.status).toBe(404);
    expect(getR2GetCount()).toBe(r2Before);

    // Delete evicts indexed cache keys as well as base and per-action keys
    const delRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${built.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `${HOST_COOKIE_NAME}=${ownerToken}`,
          'X-Requested-With': 'fetch',
        },
      }),
      env,
      ctx,
    );
    expect(delRes.status).toBe(200);
    await flush();
    expect(cacheDeleteKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=0`);
    expect(cacheDeleteKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=1`);
    expect(cacheDeleteKeys).toContain(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Hit&index=0`);
    expect(cacheStore.has(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=0`)).toBe(false);
    expect(cacheStore.has(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Normal&index=1`)).toBe(false);
    expect(cacheStore.has(`https://mewvoice.com/api/voicepacks/${built.id}/preview?action=Hit&index=0`)).toBe(false);
  });

  it('sorts by most downloads with keyset cursor pagination and distinct cache keys', async () => {
    const { env, packs } = createMockEnv();
    const { ctx, flush } = createMockCtx();

    const makePublished = (id: string, name: string, downloads: number, createdAt: string) => {
      packs.set(id, {
        id,
        name,
        author: 'Tester',
        gender: 'male',
        description: '',
        clip_counts: JSON.stringify({ Normal: 1 }),
        created_at: createdAt,
        downloads,
        score: 1,
        steam_id: '76561198000000001',
        steam_name: 'Tester',
        steam_avatar: null,
        r2_key: `library/${id}.zip`,
        published: 1,
        claim_token_hash: null,
      });
    };

    makePublished('pack-low', 'Low DL', 2, '2026-12-27T03:00:00.000Z');
    makePublished('pack-mid-old', 'Mid Old', 10, '2026-12-27T01:00:00.000Z');
    makePublished('pack-mid-new', 'Mid New', 10, '2026-12-27T02:00:00.000Z');
    makePublished('pack-high', 'High DL', 50, '2026-12-27T00:00:00.000Z');

    const page1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=downloads&limit=2', {
        headers: { 'CF-Connecting-IP': '10.10.0.1' },
      }),
      env,
      ctx,
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      packs: { id: string; downloads: number }[];
      total: number;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page1.total).toBe(4);
    expect(page1.packs.map((p) => p.id)).toEqual(['pack-high', 'pack-mid-new']);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    await flush();
    expect(cachePutKeys.some((k) => k.includes('sort=downloads'))).toBe(true);

    const page2Res = await app.fetch(
      new Request(
        `https://mewvoice.com/api/voicepacks?sort=downloads&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
        { headers: { 'CF-Connecting-IP': '10.10.0.1' } },
      ),
      env,
      ctx,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      packs: { id: string; downloads: number }[];
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page2.packs.map((p) => p.id)).toEqual(['pack-mid-old', 'pack-low']);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
  });

  it('tracks downloads accurately: ignores HEAD and 500 errors, sets no-store, hashes IPs, and deduplicates per IP+pack for 24h', async () => {
    const { env, packs, r2, downloadEvents } = createMockEnv();
    const { ctx } = createMockCtx();

    const zipBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]);
    const zipSha = await sha256Hex(zipBytes.buffer);

    const addPublishedPack = (id: string, opts: { oversizeLegacy?: boolean } = {}) => {
      packs.set(id, {
        id,
        name: `Pack ${id}`,
        author: 'Tester',
        gender: 'male',
        description: '',
        clip_counts: JSON.stringify({ Normal: 1 }),
        created_at: '2026-12-27T00:00:00.000Z',
        downloads: 0,
        score: 1,
        steam_id: '76561198000000001',
        steam_name: 'Tester',
        steam_avatar: null,
        r2_key: `library/${id}.zip`,
        published: 1,
        claim_token_hash: null,
      });
      r2.set(`library/${id}.zip`, {
        bytes: zipBytes,
        sizeOverride: opts.oversizeLegacy ? 60 * 1024 * 1024 : undefined,
        httpMetadata: { contentType: 'application/zip' },
        customMetadata: opts.oversizeLegacy ? undefined : { sha256: zipSha },
      });
    };

    addPublishedPack('dl-pack-1');
    addPublishedPack('dl-pack-2');
    addPublishedPack('dl-oversize', { oversizeLegacy: true });

    // 1. HEAD request returns 200 + headers without incrementing downloads
    const headRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        method: 'HEAD',
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('X-MewVoice-SHA256')).toBe(zipSha);
    expect(headRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(packs.get('dl-pack-1')?.downloads).toBe(0);
    expect(downloadEvents.size).toBe(0);

    // 2. 500 error (oversized legacy pack) does NOT increment downloads
    const errRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-oversize/download-published', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(errRes.status).toBe(500);
    expect(packs.get('dl-oversize')?.downloads).toBe(0);

    // 3. First GET from IP A increments downloads (0 -> 1) and stores only a 64-hex hash
    const firstGet = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(firstGet.status).toBe(200);
    expect(firstGet.headers.get('Cache-Control')).toBe('private, no-store');
    expect(packs.get('dl-pack-1')?.downloads).toBe(1);
    const storedKeys = [...downloadEvents.keys()];
    expect(storedKeys).toHaveLength(1);
    expect(storedKeys[0]).not.toContain('198.51.100.10');
    expect(storedKeys[0]).toMatch(/^dl-pack-1:[0-9a-f]{64}$/);

    // 4. Repeat GET from same IP within 24h returns ZIP but does NOT increment
    const repeatGet = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(repeatGet.status).toBe(200);
    expect((await repeatGet.arrayBuffer()).byteLength).toBe(zipBytes.byteLength);
    expect(packs.get('dl-pack-1')?.downloads).toBe(1);

    // 5. Same IP downloading a DIFFERENT pack still counts independently
    const otherPackGet = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-2/download-published', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(otherPackGet.status).toBe(200);
    expect(packs.get('dl-pack-2')?.downloads).toBe(1);

    // 6. Different IP (IPv6) increments once, and second address in same /64 deduplicates
    const v6a = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        headers: { 'CF-Connecting-IP': '2001:db8:abcd:1234::1' },
      }),
      env,
      ctx,
    );
    expect(v6a.status).toBe(200);
    expect(packs.get('dl-pack-1')?.downloads).toBe(2);

    const v6b = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        headers: { 'CF-Connecting-IP': '2001:db8:abcd:1234::9999' },
      }),
      env,
      ctx,
    );
    expect(v6b.status).toBe(200);
    expect(packs.get('dl-pack-1')?.downloads).toBe(2);

    // 7. After the 24h dedupe window expires, IP A counts again (2 -> 3)
    downloadEvents.set(storedKeys[0], new Date(Date.now() - 1000).toISOString());
    const afterExpiry = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/dl-pack-1/download-published', {
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
      }),
      env,
      ctx,
    );
    expect(afterExpiry.status).toBe(200);
    expect(packs.get('dl-pack-1')?.downloads).toBe(3);
  });

  it('supports reverse sorting (order=asc) with keyset pagination and isolated cache keys for newest, top, and downloads', async () => {
    const { env, packs } = createMockEnv();
    const { ctx, flush } = createMockCtx();

    const addPack = (id: string, createdAt: string, score: number, downloads: number) => {
      packs.set(id, {
        id,
        name: id,
        author: 'Tester',
        gender: 'male',
        description: '',
        clip_counts: JSON.stringify({ Normal: 1 }),
        created_at: createdAt,
        downloads,
        score,
        steam_id: '76561198000000001',
        steam_name: 'Tester',
        steam_avatar: null,
        r2_key: `library/${id}.zip`,
        published: 1,
        claim_token_hash: null,
      });
    };

    addPack('p-oldest', '2026-12-27T01:00:00.000Z', 20, 100);
    addPack('p-middle', '2026-12-27T02:00:00.000Z', 5, 10);
    addPack('p-newest', '2026-12-27T03:00:00.000Z', 1, 50);

    // 1. Reversed newest -> oldest first, paginated with cursor
    const n1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=newest&order=asc&limit=2', {
        headers: { 'CF-Connecting-IP': '10.11.0.1' },
      }),
      env,
      ctx,
    );
    const n1 = (await n1Res.json()) as { packs: { id: string }[]; nextCursor: string | null; hasMore: boolean };
    expect(n1.packs.map((p) => p.id)).toEqual(['p-oldest', 'p-middle']);
    expect(n1.hasMore).toBe(true);
    await flush();
    expect(cachePutKeys.some((k) => k.includes('sort=newest&order=asc'))).toBe(true);

    const n2Res = await app.fetch(
      new Request(
        `https://mewvoice.com/api/voicepacks?sort=newest&order=asc&limit=2&cursor=${encodeURIComponent(n1.nextCursor!)}`,
        { headers: { 'CF-Connecting-IP': '10.11.0.1' } },
      ),
      env,
      ctx,
    );
    const n2 = (await n2Res.json()) as { packs: { id: string }[]; hasMore: boolean };
    expect(n2.packs.map((p) => p.id)).toEqual(['p-newest']);
    expect(n2.hasMore).toBe(false);

    // 2. Reversed top -> lowest score first
    const tRes = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=top&order=asc&limit=10', {
        headers: { 'CF-Connecting-IP': '10.11.0.1' },
      }),
      env,
      ctx,
    );
    const t = (await tRes.json()) as { packs: { id: string }[] };
    expect(t.packs.map((p) => p.id)).toEqual(['p-newest', 'p-middle', 'p-oldest']);

    // 3. Reversed downloads -> fewest downloads first, with cursor pagination
    const d1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?sort=downloads&order=asc&limit=2', {
        headers: { 'CF-Connecting-IP': '10.11.0.1' },
      }),
      env,
      ctx,
    );
    const d1 = (await d1Res.json()) as { packs: { id: string }[]; nextCursor: string | null };
    expect(d1.packs.map((p) => p.id)).toEqual(['p-middle', 'p-newest']);

    const d2Res = await app.fetch(
      new Request(
        `https://mewvoice.com/api/voicepacks?sort=downloads&order=asc&limit=2&cursor=${encodeURIComponent(d1.nextCursor!)}`,
        { headers: { 'CF-Connecting-IP': '10.11.0.1' } },
      ),
      env,
      ctx,
    );
    const d2 = (await d2Res.json()) as { packs: { id: string }[]; hasMore: boolean };
    expect(d2.packs.map((p) => p.id)).toEqual(['p-oldest']);
    expect(d2.hasMore).toBe(false);
  });

  it('pushes hasRecommended=true into SQL so total and page size stay accurate', async () => {
    const { env, packs } = createMockEnv();
    const { ctx } = createMockCtx();

    const fullCounts = JSON.stringify({
      Normal: 4,
      Hit: 5,
      Angry: 4,
      Happy: 4,
      Death: 4,
      Sad: 4,
      Hiss: 4,
      Purr: 4,
      Sing: 1,
    });
    const partialCounts = JSON.stringify({ Normal: 1, Hit: 1 });

    const addPack = (id: string, createdAt: string, clipCounts: string) => {
      packs.set(id, {
        id,
        name: id,
        author: 'Tester',
        gender: 'male',
        description: '',
        clip_counts: clipCounts,
        created_at: createdAt,
        downloads: 0,
        score: 1,
        steam_id: '76561198000000001',
        steam_name: 'Tester',
        steam_avatar: null,
        r2_key: `library/${id}.zip`,
        published: 1,
        claim_token_hash: null,
      });
    };

    addPack('partial-newest', '2026-12-31T04:00:00.000Z', partialCounts);
    addPack('complete-1', '2026-12-31T03:00:00.000Z', fullCounts);
    addPack('partial-mid', '2026-12-31T02:00:00.000Z', partialCounts);
    addPack('complete-2', '2026-12-31T01:00:00.000Z', fullCounts);

    const res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?hasRecommended=true&limit=2', {
        headers: { 'CF-Connecting-IP': '10.12.0.1' },
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { packs: { id: string }[]; total: number; hasMore: boolean };
    expect(body.total).toBe(2);
    expect(body.hasMore).toBe(false);
    expect(body.packs.map((p) => p.id)).toEqual(['complete-1', 'complete-2']);
  });
});
