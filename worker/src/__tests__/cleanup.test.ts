import { describe, it, expect, vi } from 'vitest';
import { cleanupExpiredBuilds } from '../lib/cleanup';

function mockEnv(rows: { id: string; r2_key: string }[]) {
  const deletedKeys: string[] = [];
  const deletedIds: unknown[] = [];

  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => ({ results: rows }),
          run: async () => {
            if (sql.startsWith('DELETE')) deletedIds.push(...args);
            return { success: true };
          },
        }),
      }),
    },
    PACKS_BUCKET: {
      delete: vi.fn(async (keys: string | string[]) => {
        if (Array.isArray(keys)) deletedKeys.push(...keys);
        else deletedKeys.push(keys);
      }),
    },
  };

  return { env: env as unknown as Parameters<typeof cleanupExpiredBuilds>[0], deletedKeys, deletedIds };
}

describe('cleanupExpiredBuilds', () => {
  it('no-ops when no expired builds exist', async () => {
    const { env, deletedKeys, deletedIds } = mockEnv([]);
    const res = await cleanupExpiredBuilds(env);
    expect(res).toEqual({ deleted: 0 });
    expect(deletedKeys).toEqual([]);
    expect(deletedIds).toEqual([]);
  });

  it('deletes expired builds from both R2 and D1', async () => {
    const { env, deletedKeys, deletedIds } = mockEnv([
      { id: 'old1', r2_key: 'builds/old1.zip' },
      { id: 'old2', r2_key: 'builds/old2.zip' },
    ]);
    const res = await cleanupExpiredBuilds(env);
    expect(res).toEqual({ deleted: 2 });
    expect(deletedKeys).toEqual(['builds/old1.zip', 'builds/old2.zip']);
    expect(deletedIds).toEqual(['old1', 'old2']);
  });
});
