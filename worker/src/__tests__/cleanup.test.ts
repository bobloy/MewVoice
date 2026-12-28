import { describe, it, expect, vi } from 'vitest';
import { cleanupExpiredBuilds } from '../lib/cleanup';

function mockEnv(initialRows: { id: string; r2_key: string; published?: number }[]) {
  const remaining = initialRows.map((r) => ({ ...r, published: r.published ?? 0 }));
  const deletedKeys: string[] = [];
  const deletedIds: unknown[] = [];
  const sqlLog: string[] = [];
  let noncesPurged = false;
  let downloadEventsPurged = false;

  const env = {
    DB: {
      prepare: (rawSql: string) => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        sqlLog.push(sql);
        const makeExec = (args: unknown[]) => ({
          all: async () => {
            const limit = Number(args[0] ?? 100);
            const slice = remaining.filter((r) => r.published === 0).slice(0, limit);
            return { results: slice.map(({ id, r2_key }) => ({ id, r2_key })) };
          },
          run: async () => {
            if (sql.startsWith('DELETE FROM openid_nonces')) {
              noncesPurged = true;
              return { success: true, meta: { changes: 1 } };
            }
            if (sql.startsWith('DELETE FROM download_events')) {
              downloadEventsPurged = true;
              return { success: true, meta: { changes: 1 } };
            }
            if (sql.startsWith('DELETE FROM packs')) {
              const idSet = new Set(args.map(String));
              let changes = 0;
              for (let i = remaining.length - 1; i >= 0; i--) {
                if (idSet.has(remaining[i].id) && remaining[i].published === 0) {
                  deletedIds.push(remaining[i].id);
                  remaining.splice(i, 1);
                  changes += 1;
                }
              }
              return { success: true, meta: { changes } };
            }
            return { success: true };
          },
        });
        return {
          ...makeExec([]),
          bind: (...args: unknown[]) => makeExec(args),
        };
      },
    },
    PACKS_BUCKET: {
      delete: vi.fn(async (keys: string | string[]) => {
        if (Array.isArray(keys)) deletedKeys.push(...keys);
        else deletedKeys.push(keys);
      }),
    },
  };

  return {
    env: env as unknown as Parameters<typeof cleanupExpiredBuilds>[0],
    deletedKeys,
    deletedIds,
    sqlLog,
    isNoncesPurged: () => noncesPurged,
    isDownloadEventsPurged: () => downloadEventsPurged,
  };
}

describe('cleanupExpiredBuilds', () => {
  it('no-ops pack deletion when no expired builds exist, but still purges expired openid_nonces and download_events', async () => {
    const { env, deletedKeys, deletedIds, isNoncesPurged, isDownloadEventsPurged } = mockEnv([]);
    const res = await cleanupExpiredBuilds(env);
    expect(res).toEqual({ deleted: 0 });
    expect(deletedKeys).toEqual([]);
    expect(deletedIds).toEqual([]);
    expect(isNoncesPurged()).toBe(true);
    expect(isDownloadEventsPurged()).toBe(true);
  });

  it('deletes expired unpublished builds with AND published = 0 guard and loops batches', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      id: `old${i}`,
      r2_key: `builds/old${i}.zip`,
    }));
    const { env, deletedKeys, deletedIds, sqlLog, isNoncesPurged } = mockEnv(rows);

    const res = await cleanupExpiredBuilds(env, 2);
    expect(res).toEqual({ deleted: 5 });
    expect(deletedKeys).toHaveLength(5);
    expect(deletedIds).toHaveLength(5);
    expect(isNoncesPurged()).toBe(true);

    const packDeletes = sqlLog.filter((s) => s.startsWith('DELETE FROM packs'));
    expect(packDeletes).toHaveLength(3); // 2 + 2 + 1
    for (const stmt of packDeletes) {
      expect(stmt).toContain('AND published = 0');
    }
  });

  it('caps cleanup at 50 batches per invocation', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({
      id: `b${i}`,
      r2_key: `builds/b${i}.zip`,
    }));
    const { env, deletedIds } = mockEnv(rows);

    const res = await cleanupExpiredBuilds(env, 1);
    expect(res).toEqual({ deleted: 50 });
    expect(deletedIds).toHaveLength(50);
  });
});
