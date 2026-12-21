import type { Env } from '../types';

/**
 * Delete unpublished builds older than the 7-day download window, from both
 * R2 and D1, so abandoned builds do not accumulate storage cost.
 */
export async function cleanupExpiredBuilds(
  env: Pick<Env, 'DB' | 'PACKS_BUCKET'>,
  batchLimit = 100,
): Promise<{ deleted: number }> {
  const result = await env.DB.prepare(
    `SELECT id, r2_key FROM packs
     WHERE published = 0 AND created_at <= datetime('now', '-7 days')
     LIMIT ?`,
  )
    .bind(batchLimit)
    .all<{ id: string; r2_key: string }>();

  const rows = result.results || [];
  if (rows.length === 0) return { deleted: 0 };

  await env.PACKS_BUCKET.delete(rows.map((r) => r.r2_key));

  const placeholders = rows.map(() => '?').join(', ');
  await env.DB.prepare(`DELETE FROM packs WHERE id IN (${placeholders})`)
    .bind(...rows.map((r) => r.id))
    .run();

  return { deleted: rows.length };
}
