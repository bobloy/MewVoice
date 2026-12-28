import type { Env } from '../types';

const MAX_CLEANUP_BATCHES = 50;

/**
 * Delete unpublished builds older than the 7-day download window, from both
 * R2 and D1, and purge expired OpenID replay nonces.
 */
export async function cleanupExpiredBuilds(
  env: Pick<Env, 'DB' | 'PACKS_BUCKET'>,
  batchLimit = 100,
): Promise<{ deleted: number }> {
  let totalDeleted = 0;

  for (let batch = 0; batch < MAX_CLEANUP_BATCHES; batch++) {
    const result = await env.DB.prepare(
      `SELECT id, r2_key FROM packs
       WHERE published = 0 AND created_at <= datetime('now', '-7 days')
       LIMIT ?`,
    )
      .bind(batchLimit)
      .all<{ id: string; r2_key: string }>();

    const rows = result.results || [];
    if (rows.length === 0) break;

    await env.PACKS_BUCKET.delete(rows.map((r) => r.r2_key));

    const placeholders = rows.map(() => '?').join(', ');
    const deleteResult = await env.DB.prepare(
      `DELETE FROM packs WHERE id IN (${placeholders}) AND published = 0`,
    )
      .bind(...rows.map((r) => r.id))
      .run();

    totalDeleted += deleteResult?.meta?.changes ?? rows.length;

    if (rows.length < batchLimit) break;
  }

  // Always purge expired OpenID response nonces and download deduplication records
  await env.DB.prepare(
    `DELETE FROM openid_nonces WHERE expires_at <= datetime('now')`,
  ).run();
  await env.DB.prepare(
    `DELETE FROM download_events WHERE expires_at <= ?`,
  )
    .bind(new Date().toISOString())
    .run();

  return { deleted: totalDeleted };
}
