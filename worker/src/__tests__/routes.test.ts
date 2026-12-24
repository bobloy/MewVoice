import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { app } from '../index';
import { createJwtToken, COOKIE_NAME } from '../lib/jwt';
import { resetRateLimits } from '../lib/rateLimit';
import type { Env, PackRow } from '../types';

const TEST_SECRET = 'test-jwt-secret-key-for-routes-integration-12345';

interface StoredObject {
  bytes: Uint8Array;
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

function createMockEnv() {
  const packs = new Map<string, PackRow>();
  const votes = new Map<string, number>(); // `${packId}:${steamId}` -> vote
  const r2 = new Map<string, StoredObject>();

  const toReadableStream = (bytes: Uint8Array) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice());
        controller.close();
      },
    });

  const makeStatement = (rawSql: string, bound: unknown[] = []) => {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    const executeAll = () => {
      if (sql.startsWith('SELECT p.*, v.vote as user_vote FROM packs p')) {
        const steamId = String(bound[0] ?? '');
        const hasOffset = sql.includes('OFFSET ?');
        const limit = Number(bound[hasOffset ? bound.length - 2 : bound.length - 1]);
        const offset = hasOffset ? Number(bound[bound.length - 1]) : 0;

        let rows = [...packs.values()].filter((p) => p.published === 1);
        const minScore = Number(bound[1] ?? 0);
        rows = rows.filter((p) => p.score >= minScore);

        rows.sort((a, b) =>
          b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
        );

        // Keyset cursor support for newest sort in tests
        if (sql.includes('(p.created_at < ? OR (p.created_at = ? AND p.id < ?))')) {
          const cursorCreated = String(bound[2]);
          const cursorId = String(bound[4]);
          rows = rows.filter(
            (p) =>
              p.created_at < cursorCreated ||
              (p.created_at === cursorCreated && p.id < cursorId),
          );
        }

        const sliced = rows.slice(offset, offset + limit).map((p) => ({
          ...p,
          user_vote: steamId ? (votes.get(`${p.id}:${steamId}`) ?? null) : null,
        }));
        return { results: sliced };
      }
      return { results: [] };
    };

    const executeFirst = () => {
      if (sql.startsWith('SELECT r2_key FROM packs WHERE id = ? AND published = 0')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 0) return null;
        return { r2_key: row.r2_key };
      }
      if (sql.startsWith('SELECT r2_key FROM packs WHERE id = ? AND published = 1')) {
        const row = packs.get(String(bound[0]));
        if (!row || row.published !== 1) return null;
        return { r2_key: row.r2_key };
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
        const minScore = Number(bound[0] ?? 0);
        const total = [...packs.values()].filter((p) => p.published === 1 && p.score >= minScore).length;
        return { total };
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
      if (sql.startsWith('INSERT INTO packs')) {
        const [id, name, author, gender, description, clipCounts, createdAt, r2Key] = bound;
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
          steam_id: null,
          steam_name: null,
          steam_avatar: null,
          r2_key: String(r2Key),
          published: 0,
        });
      } else if (sql.startsWith('UPDATE packs SET published = 1')) {
        const [r2Key, steamId, steamName, steamAvatar, id] = bound;
        const row = packs.get(String(id));
        if (row) {
          row.published = 1;
          row.score = 1;
          row.r2_key = String(r2Key);
          row.steam_id = String(steamId);
          row.steam_name = String(steamName);
          row.steam_avatar = String(steamAvatar);
        }
      } else if (sql.startsWith('UPDATE packs SET downloads = downloads + 1')) {
        const row = packs.get(String(bound[0]));
        if (row) row.downloads += 1;
      } else if (sql.startsWith('UPDATE packs SET score = ?')) {
        const row = packs.get(String(bound[1]));
        if (row) row.score = Number(bound[0]);
      } else if (sql.startsWith('DELETE FROM packs WHERE id = ?')) {
        const id = String(bound[0]);
        packs.delete(id);
        for (const k of [...votes.keys()]) {
          if (k.startsWith(`${id}:`)) votes.delete(k);
        }
      } else if (sql.startsWith('INSERT OR REPLACE INTO votes')) {
        if (bound.length === 2) {
          votes.set(`${bound[0]}:${bound[1]}`, 1);
        } else {
          votes.set(`${bound[0]}:${bound[1]}`, Number(bound[2]));
        }
      } else if (sql.startsWith('DELETE FROM votes')) {
        votes.delete(`${bound[0]}:${bound[1]}`);
      }
      return { success: true };
    };

    return {
      bind: (...args: unknown[]) => makeStatement(rawSql, args),
      all: async () => executeAll(),
      first: async () => executeFirst(),
      run: async () => executeRun(),
    };
  };

  const env: Env = {
    DB: { prepare: (sql: string) => makeStatement(sql) } as unknown as D1Database,
    PACKS_BUCKET: {
      put: async (key: string, value: ArrayBuffer | ReadableStream<Uint8Array>, opts?: R2PutOptions) => {
        const bytes =
          value instanceof ReadableStream
            ? new Uint8Array(await new Response(value).arrayBuffer())
            : new Uint8Array(value.slice(0));
        r2.set(key, {
          bytes,
          httpMetadata: opts?.httpMetadata as R2HTTPMetadata | undefined,
          customMetadata: opts?.customMetadata,
        });
      },
      get: async (key: string) => {
        const item = r2.get(key);
        if (!item) return null;
        return {
          body: toReadableStream(item.bytes),
          arrayBuffer: async () => item.bytes.slice().buffer,
          httpMetadata: item.httpMetadata,
          customMetadata: item.customMetadata,
        };
      },
      delete: async (keys: string | string[]) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) r2.delete(k);
      },
    } as unknown as R2Bucket,
    JWT_SECRET: TEST_SECRET,
    STEAM_API_KEY: 'fake',
    SITE_ORIGIN: 'https://mewvoice.com',
  };

  return { env, packs, votes, r2 };
}

const mockCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

function buildForm(name: string): FormData {
  const fd = new FormData();
  fd.append('name', name);
  fd.append('author', 'Tester');
  fd.append('gender', 'male');
  fd.append('description', 'Integration test pack');
  fd.append('clips', makeValidWavBlob(0.1), 'normal1.wav');
  fd.append('clip_actions', 'Normal');
  return fd;
}

describe('worker HTTP routes integration', () => {
  const originalCaches = (globalThis as unknown as { caches?: unknown }).caches;

  beforeAll(() => {
    (globalThis as unknown as { caches: unknown }).caches = {
      default: {
        match: async () => undefined,
        put: async () => {},
      },
    };
  });

  afterAll(() => {
    (globalThis as unknown as { caches?: unknown }).caches = originalCaches;
  });

  beforeEach(() => {
    resetRateLimits();
  });

  it('serves /api/health with security headers', async () => {
    const { env } = createMockEnv();
    const res = await app.fetch(new Request('https://mewvoice.com/api/health'), env, mockCtx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', version: '1.0.0' });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('handles full build -> download -> publish -> list cursor -> vote -> download-published -> delete lifecycle', async () => {
    const { env, packs, r2 } = createMockEnv();
    const ownerToken = await createJwtToken(
      { steam_id: '76561198000000001', persona_name: 'OwnerCat', avatar_url: '' },
      TEST_SECRET,
    );
    const otherToken = await createJwtToken(
      { steam_id: '76561198000000002', persona_name: 'OtherCat', avatar_url: '' },
      TEST_SECRET,
    );

    // 1. Build pack 1
    const buildRes1 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.0.0.1' },
        body: buildForm('Pack One'),
      }),
      env,
      mockCtx,
    );
    expect(buildRes1.status).toBe(200);
    const build1 = (await buildRes1.json()) as { id: string; sha256: string; downloadUrl: string };
    expect(build1.sha256).toMatch(/^[0-9a-f]{64}$/);

    // 2. Download unpublished build and verify SHA-256 header + bytes
    const dlRes = await app.fetch(
      new Request(`https://mewvoice.com${build1.downloadUrl}`),
      env,
      mockCtx,
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('X-MewVoice-SHA256')).toBe(build1.sha256);
    const dlBytes = await dlRes.arrayBuffer();
    expect(await sha256Hex(dlBytes)).toBe(build1.sha256);

    // 3. Publish requires auth
    const unauthPub = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/publish`, { method: 'POST' }),
      env,
      mockCtx,
    );
    expect(unauthPub.status).toBe(401);

    // 4. Publish streams builds/ -> library/, preserves sha256 metadata, deletes builds/
    const pubRes1 = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/publish`, {
        method: 'POST',
        headers: { Cookie: `${COOKIE_NAME}=${ownerToken}` },
      }),
      env,
      mockCtx,
    );
    expect(pubRes1.status).toBe(200);
    expect(r2.has(`builds/${build1.id}.zip`)).toBe(false);
    expect(r2.get(`library/${build1.id}.zip`)?.customMetadata?.sha256).toBe(build1.sha256);

    // Unpublished download route redirects once pack is published (Issue #132)
    const oldDlAfterPublish = await app.fetch(
      new Request(`https://mewvoice.com${build1.downloadUrl}`, { redirect: 'manual' }),
      env,
      mockCtx,
    );
    expect(oldDlAfterPublish.status).toBe(302);
    expect(oldDlAfterPublish.headers.get('Location')).toBe(`/api/voicepacks/${build1.id}/download-published`);

    // Unknown build ID still returns 404
    const missingDl = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/doesnotexist/download'),
      env,
      mockCtx,
    );
    expect(missingDl.status).toBe(404);

    // Build & publish pack 2 for cursor pagination
    const buildRes2 = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '10.0.0.2' },
        body: buildForm('Pack Two'),
      }),
      env,
      mockCtx,
    );
    const build2 = (await buildRes2.json()) as { id: string };
    // Ensure distinct created_at timestamps
    const row1 = packs.get(build1.id)!;
    const row2 = packs.get(build2.id)!;
    row1.created_at = '2026-12-20T00:00:00.000Z';
    row2.created_at = '2026-12-21T00:00:00.000Z';

    await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build2.id}/publish`, {
        method: 'POST',
        headers: { Cookie: `${COOKIE_NAME}=${ownerToken}` },
      }),
      env,
      mockCtx,
    );

    // 5. Keyset cursor pagination across 2 pages of limit=1
    const page1Res = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks?limit=1&sort=newest'),
      env,
      mockCtx,
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as { packs: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(page1.packs.map((p) => p.id)).toEqual([build2.id]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks?limit=1&sort=newest&cursor=${encodeURIComponent(page1.nextCursor!)}`),
      env,
      mockCtx,
    );
    const page2 = (await page2Res.json()) as { packs: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(page2.packs.map((p) => p.id)).toEqual([build1.id]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();

    // 6. Download published pack increments downloads and sends SHA-256 header
    const pubDlRes = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/download-published`),
      env,
      mockCtx,
    );
    expect(pubDlRes.status).toBe(200);
    expect(pubDlRes.headers.get('X-MewVoice-SHA256')).toBe(build1.sha256);
    expect(packs.get(build1.id)?.downloads).toBe(1);

    // 7. Voting requires auth and updates score
    const unauthVote = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vote: 1 }),
      }),
      env,
      mockCtx,
    );
    expect(unauthVote.status).toBe(401);

    const voteDown = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${COOKIE_NAME}=${otherToken}`,
        },
        body: JSON.stringify({ vote: -1 }),
      }),
      env,
      mockCtx,
    );
    expect(await voteDown.json()).toEqual({ score: 0, userVote: -1 });

    const voteClear = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}/vote`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${COOKIE_NAME}=${otherToken}`,
        },
        body: JSON.stringify({ vote: 0 }),
      }),
      env,
      mockCtx,
    );
    expect(await voteClear.json()).toEqual({ score: 1, userVote: 0 });

    // 8. Delete enforces ownership and removes both D1 row and R2 object
    const forbidDel = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}`, {
        method: 'DELETE',
        headers: { Cookie: `${COOKIE_NAME}=${otherToken}` },
      }),
      env,
      mockCtx,
    );
    expect(forbidDel.status).toBe(403);

    const okDel = await app.fetch(
      new Request(`https://mewvoice.com/api/voicepacks/${build1.id}`, {
        method: 'DELETE',
        headers: { Cookie: `${COOKIE_NAME}=${ownerToken}` },
      }),
      env,
      mockCtx,
    );
    expect(okDel.status).toBe(200);
    expect(packs.has(build1.id)).toBe(false);
    expect(r2.has(`library/${build1.id}.zip`)).toBe(false);
  });

  it('handles /api/auth/me and /api/auth/logout', async () => {
    const { env } = createMockEnv();
    const anon = await app.fetch(new Request('https://mewvoice.com/api/auth/me'), env, mockCtx);
    expect(await anon.json()).toEqual({ user: null });

    const token = await createJwtToken(
      { steam_id: '42', persona_name: 'Mew', avatar_url: 'https://example.com/a.png' },
      TEST_SECRET,
    );
    const me = await app.fetch(
      new Request('https://mewvoice.com/api/auth/me', {
        headers: { Cookie: `${COOKIE_NAME}=${token}` },
      }),
      env,
      mockCtx,
    );
    expect(await me.json()).toEqual({
      user: { steamId: '42', personaName: 'Mew', avatarUrl: 'https://example.com/a.png' },
    });

    const out = await app.fetch(
      new Request('https://mewvoice.com/api/auth/logout', { method: 'POST' }),
      env,
      mockCtx,
    );
    expect(out.status).toBe(200);
    expect(out.headers.get('Set-Cookie')).toContain(`${COOKIE_NAME}=`);
  });

  it('rate-limits POST /api/voicepacks/build with 429 and Retry-After', async () => {
    const { env } = createMockEnv();
    for (let i = 0; i < 10; i++) {
      const r = await app.fetch(
        new Request('https://mewvoice.com/api/voicepacks/build', {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '192.0.2.55' },
          body: buildForm(`RL ${i}`),
        }),
        env,
        mockCtx,
      );
      expect(r.status).toBe(200);
    }

    const blocked = await app.fetch(
      new Request('https://mewvoice.com/api/voicepacks/build', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '192.0.2.55' },
        body: buildForm('RL blocked'),
      }),
      env,
      mockCtx,
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});
