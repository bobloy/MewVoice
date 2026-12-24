import { Hono } from 'hono';
import type { Env, PackRowWithVote } from '../types';
import { VALID_ACTIONS, RECOMMENDED_CLIPS, packRowToMeta } from '../types';
import { validateWav } from '../lib/wav';
import { buildVoicePackZip, listWavFiles, extractFile, MEWVOICE_TOOL_VERSION } from '../lib/zip';
import { getCurrentUser, requireUser } from './auth';
import { rateLimit } from '../lib/rateLimit';
import { encodePackCursor, decodePackCursor } from '../lib/cursor';

export const voicepackRoutes = new Hono<{ Bindings: Env }>();

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

/** Hex-encoded SHA-256 of a buffer, used so clients can verify downloads. */
async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SHA256_HEADER = 'X-MewVoice-SHA256';

/** Build a voice pack from uploaded WAV clips */
voicepackRoutes.post('/build', rateLimit({ bucket: 'build', limit: 10, windowMs: 10 * 60_000 }), async (c) => {
  const contentLength = parseInt(c.req.header('content-length') || '0');
  if (contentLength > MAX_UPLOAD_BYTES) {
    return c.json({ detail: 'Upload too large (max 50 MB)' }, 413);
  }

  const body = await c.req.parseBody({ all: true });

  const name = String(body['name'] || '');
  const author = String(body['author'] || '');
  const gender = String(body['gender'] || 'male');
  const description = String(body['description'] || '');

  // Input validation
  if (name.length > 50) return c.json({ detail: 'Pack name must be 50 characters or less' }, 400);
  if (description.length > 200) return c.json({ detail: 'Description must be 200 characters or less' }, 400);
  if (author.length > 50) return c.json({ detail: 'Author must be 50 characters or less' }, 400);
  if (!name.trim()) return c.json({ detail: 'Pack name is required' }, 400);

  // Parse clips and actions
  const clipFiles = Array.isArray(body['clips']) ? body['clips'] : body['clips'] ? [body['clips']] : [];
  const clipActions = Array.isArray(body['clip_actions']) ? body['clip_actions'] : body['clip_actions'] ? [body['clip_actions']] : [];

  if (clipFiles.length !== clipActions.length) {
    return c.json({ detail: 'clips and clip_actions count mismatch' }, 400);
  }
  if (clipFiles.length === 0) {
    return c.json({ detail: 'No clips provided' }, 400);
  }

  const validActions = new Set<string>(VALID_ACTIONS);
  for (const a of clipActions) {
    if (!validActions.has(String(a))) {
      return c.json({ detail: `Invalid action: ${a}` }, 400);
    }
  }

  // Generate build ID and pack name
  const buildId = crypto.randomUUID().slice(0, 8);
  let safeName = name.toLowerCase().replace(/ /g, '_').replace(/[^a-z0-9_]/g, '').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!safeName) safeName = 'custom';
  const packName = `custom_${safeName}_${buildId}`;

  // Group clips by action and validate WAV headers
  const actionClips: Record<string, { index: number; data: ArrayBuffer }[]> = {};
  const clipCounts: Record<string, number> = {};

  for (let i = 0; i < clipFiles.length; i++) {
    const file = clipFiles[i];
    const action = String(clipActions[i]);

    if (!(file instanceof File)) {
      return c.json({ detail: `Clip ${i} is not a file` }, 400);
    }

    const data = await file.arrayBuffer();

    // Validate WAV header
    try {
      validateWav(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid WAV';
      return c.json({ detail: `${action} clip ${(actionClips[action]?.length || 0) + 1}: ${msg}` }, 422);
    }

    if (!actionClips[action]) actionClips[action] = [];
    actionClips[action].push({ index: actionClips[action].length + 1, data });
  }

  // Build clip counts
  for (const [action, clips] of Object.entries(actionClips)) {
    clipCounts[action] = clips.length;
  }

  // Create WAV file list for ZIP builder
  const wavFiles = Object.entries(actionClips).flatMap(([action, clips]) =>
    clips.map((clip) => ({ action, index: clip.index, data: clip.data })),
  );

  const metadata = {
    name,
    author,
    gender,
    description,
    pack_name: packName,
    build_id: buildId,
    clip_counts: clipCounts,
    created_at: new Date().toISOString(),
    tool_version: MEWVOICE_TOOL_VERSION,
  };

  // Build ZIP in memory
  const zipBuffer = await buildVoicePackZip(packName, metadata, wavFiles);

  // Upload to R2 (with a checksum clients can verify after download)
  const sha256 = await sha256Hex(zipBuffer);
  const r2Key = `builds/${buildId}.zip`;
  await c.env.PACKS_BUCKET.put(r2Key, zipBuffer, {
    httpMetadata: { contentType: 'application/zip' },
    customMetadata: { sha256 },
  });

  // Store build metadata in D1 (unpublished)
  await c.env.DB.prepare(
    `INSERT INTO packs (id, name, author, gender, description, clip_counts, created_at, r2_key, published)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  )
    .bind(buildId, name, author, gender, description, JSON.stringify(clipCounts), metadata.created_at, r2Key)
    .run();

  return c.json({
    id: buildId,
    packName,
    downloadUrl: `/api/voicepacks/${buildId}/download`,
    tool_version: MEWVOICE_TOOL_VERSION,
    sha256,
  });
});

/** Download a built (unpublished) voice pack ZIP */
voicepackRoutes.get('/:buildId/download', async (c) => {
  const buildId = c.req.param('buildId');

  // Restrict to unpublished builds created within the last 7 days.
  // This prevents indefinite exposure of builds and stops the endpoint
  // from serving published packs (which have their own download route).
  const row = await c.env.DB.prepare(
    `SELECT r2_key FROM packs
     WHERE id = ? AND published = 0
       AND created_at > datetime('now', '-7 days')`,
  ).bind(buildId).first<{ r2_key: string }>();
  if (!row) {
    const publishedRow = await c.env.DB.prepare(
      'SELECT id FROM packs WHERE id = ? AND published = 1',
    ).bind(buildId).first<{ id: string }>();
    if (publishedRow) {
      return c.redirect(`/api/voicepacks/${buildId}/download-published`, 302);
    }
    return c.json({ detail: 'Voice pack not found' }, 404);
  }

  const obj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!obj) return c.json({ detail: 'Voice pack not found' }, 404);

  const headers: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="mewgenics_voicepack_${buildId}.zip"`,
  };
  if (obj.customMetadata?.sha256) headers[SHA256_HEADER] = obj.customMetadata.sha256;

  return new Response(obj.body, { headers });
});

/** Publish a built voice pack to the community library */
voicepackRoutes.post('/:buildId/publish', rateLimit({ bucket: 'publish', limit: 10, windowMs: 10 * 60_000 }), async (c) => {
  let user;
  try {
    user = await requireUser(c);
  } catch {
    return c.json({ detail: 'Login required' }, 401);
  }

  const buildId = c.req.param('buildId');

  const row = await c.env.DB.prepare('SELECT r2_key FROM packs WHERE id = ? AND published = 0').bind(buildId).first<{ r2_key: string }>();
  if (!row) return c.json({ detail: 'Build not found' }, 404);

  // Copy from builds/ to library/ in R2 by streaming the body (no full-ZIP buffering in Worker memory)
  const buildObj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!buildObj) return c.json({ detail: 'Build not found in storage' }, 404);

  const libraryKey = `library/${buildId}.zip`;
  await c.env.PACKS_BUCKET.put(libraryKey, buildObj.body, {
    httpMetadata: buildObj.httpMetadata,
    customMetadata: buildObj.customMetadata,
  });

  // Update D1: mark as published, set ownership and initial score
  await c.env.DB.prepare(
    `UPDATE packs SET published = 1, score = 1, r2_key = ?, steam_id = ?, steam_name = ?, steam_avatar = ? WHERE id = ?`,
  )
    .bind(libraryKey, user.steam_id, user.persona_name, user.avatar_url, buildId)
    .run();

  // Delete original build from R2 to save space
  await c.env.PACKS_BUCKET.delete(row.r2_key);

  // Auto-upvote by author
  await c.env.DB.prepare('INSERT OR REPLACE INTO votes (pack_id, steam_id, vote) VALUES (?, ?, 1)')
    .bind(buildId, user.steam_id)
    .run();

  // Return the published pack metadata
  const pack = await c.env.DB.prepare(
    `SELECT p.*, v.vote as user_vote FROM packs p LEFT JOIN votes v ON v.pack_id = p.id AND v.steam_id = ? WHERE p.id = ?`,
  )
    .bind(user.steam_id, buildId)
    .first<PackRowWithVote>();

  if (!pack) return c.json({ detail: 'Pack not found after publish' }, 500);
  return c.json(packRowToMeta(pack));
});

/** List published voice packs with filtering, sorting, and pagination */
voicepackRoutes.get('/', async (c) => {
  const user = await getCurrentUser(c);

  // Check cache for anonymous requests
  const cache = caches.default;
  const cacheKey = new Request(c.req.url, c.req.raw);
  if (!user) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const offset = Math.max(0, parseInt(c.req.query('offset') || '0') || 0);
  const limit = Math.min(100, Math.max(1, parseInt(c.req.query('limit') || '20') || 20));
  const sortRaw = c.req.query('sort') || 'newest';
  const sort = sortRaw === 'top' ? 'top' : 'newest';
  const cursor = decodePackCursor(c.req.query('cursor'), sort);
  const q = (c.req.query('q') || '').slice(0, 100);
  const genderRaw = c.req.query('gender') || 'all';
  const gender = ['male', 'female', 'all'].includes(genderRaw) ? genderRaw : 'all';
  const minScore = parseInt(c.req.query('minScore') || '0') || 0;
  const hasRecommended = c.req.query('hasRecommended') === 'true';
  const authorFilter = c.req.query('author') || '';

  // Build dynamic WHERE clause
  const conditions: string[] = ['p.published = 1'];
  const params: (string | number)[] = [];

  if (q) {
    const pattern = `%${q}%`;
    conditions.push('(p.name LIKE ? OR p.description LIKE ? OR p.steam_name LIKE ? OR p.author LIKE ?)');
    params.push(pattern, pattern, pattern, pattern);
  }

  if (gender !== 'all') {
    conditions.push('p.gender = ?');
    params.push(gender);
  }

  conditions.push('p.score >= ?');
  params.push(minScore);

  if (authorFilter) {
    conditions.push('p.steam_id = ?');
    params.push(authorFilter);
  }

  const whereClause = conditions.join(' AND ');
  const orderClause = sort === 'top'
    ? 'p.score DESC, p.created_at DESC, p.id DESC'
    : 'p.created_at DESC, p.id DESC';

  // Count total matching (before the keyset condition so `total` stays stable across pages)
  const countResult = await c.env.DB.prepare(`SELECT COUNT(*) as total FROM packs p WHERE ${whereClause}`)
    .bind(...params)
    .first<{ total: number }>();
  const total = countResult?.total || 0;

  // Keyset pagination: when a valid cursor is supplied, seek past the last row of the previous page
  // instead of scanning OFFSET rows. Falls back to OFFSET when no/invalid cursor (backward compatible).
  const pageParams = [...params];
  let pageWhere = whereClause;
  if (cursor) {
    if (sort === 'top') {
      pageWhere += ' AND (p.score < ? OR (p.score = ? AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))))';
      pageParams.push(cursor.score as number, cursor.score as number, cursor.createdAt, cursor.createdAt, cursor.id);
    } else {
      pageWhere += ' AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))';
      pageParams.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
  }

  // Fetch limit + 1 rows to detect whether another page exists
  const steamId = user?.steam_id || '';
  const query = `
    SELECT p.*, v.vote as user_vote
    FROM packs p
    LEFT JOIN votes v ON v.pack_id = p.id AND v.steam_id = ?
    WHERE ${pageWhere}
    ORDER BY ${orderClause}
    LIMIT ? ${cursor ? '' : 'OFFSET ?'}
  `;
  const queryParams: (string | number)[] = [steamId, ...pageParams, limit + 1];
  if (!cursor) queryParams.push(offset);

  const result = await c.env.DB.prepare(query)
    .bind(...queryParams)
    .all<PackRowWithVote>();

  const rows = result.results || [];
  const hasMoreRows = rows.length > limit;
  const pageRows = hasMoreRows ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor = hasMoreRows && lastRow
    ? encodePackCursor({
        sort,
        createdAt: lastRow.created_at,
        id: lastRow.id,
        ...(sort === 'top' ? { score: lastRow.score } : {}),
      })
    : null;

  let packs = pageRows.map(packRowToMeta);

  // Client-side filter for hasRecommended (uses JSON clip_counts)
  if (hasRecommended) {
    packs = packs.filter((p) =>
      Object.entries(RECOMMENDED_CLIPS).every(
        ([action, rec]) => (p.clipCounts[action] || 0) >= rec,
      ),
    );
  }

  if (!user) {
    packs.forEach((p) => { p.userVote = null; });
  } else {
    packs.forEach((p) => { if (p.userVote === null) p.userVote = 0; });
  }

  const response = c.json({
    packs,
    total,
    hasMore: hasMoreRows,
    nextCursor,
  });

  // Cache anonymous responses; TTL is configurable via CACHE_TTL_SECONDS env var (default 60 s).
  const cacheTtl = Math.max(0, parseInt(c.env.CACHE_TTL_SECONDS || '60', 10) || 60);
  if (!user) {
    response.headers.set('Cache-Control', `public, max-age=${cacheTtl}`);
    c.executionCtx.waitUntil(cache.put(cacheKey, response.clone()));
  } else {
    response.headers.set('Cache-Control', 'private, no-cache');
  }

  return response;
});

/** Vote on a voice pack */
voicepackRoutes.post('/:packId/vote', rateLimit({ bucket: 'vote', limit: 60, windowMs: 60_000 }), async (c) => {
  let user;
  try {
    user = await requireUser(c);
  } catch {
    return c.json({ detail: 'Login required' }, 401);
  }

  const packId = c.req.param('packId');
  const body = await c.req.json<{ vote: number }>();
  const vote = body.vote;

  if (![1, -1, 0].includes(vote)) {
    return c.json({ detail: 'Vote must be 1, -1, or 0' }, 400);
  }

  // Check pack exists
  const pack = await c.env.DB.prepare('SELECT id FROM packs WHERE id = ? AND published = 1').bind(packId).first();
  if (!pack) return c.json({ detail: 'Voice pack not found' }, 404);

  if (vote === 0) {
    // Remove vote
    await c.env.DB.prepare('DELETE FROM votes WHERE pack_id = ? AND steam_id = ?')
      .bind(packId, user.steam_id)
      .run();
  } else {
    // Upsert vote
    await c.env.DB.prepare('INSERT OR REPLACE INTO votes (pack_id, steam_id, vote) VALUES (?, ?, ?)')
      .bind(packId, user.steam_id, vote)
      .run();
  }

  // Recalculate score
  const scoreResult = await c.env.DB.prepare('SELECT COALESCE(SUM(vote), 0) as score FROM votes WHERE pack_id = ?')
    .bind(packId)
    .first<{ score: number }>();
  const newScore = scoreResult?.score || 0;

  await c.env.DB.prepare('UPDATE packs SET score = ? WHERE id = ?').bind(newScore, packId).run();

  return c.json({ score: newScore, userVote: vote });
});

/** Preview a random WAV clip from a published pack */
voicepackRoutes.get('/:packId/preview', rateLimit({ bucket: 'preview', limit: 120, windowMs: 60_000 }), async (c) => {
  const packId = c.req.param('packId');
  const actionFilter = c.req.query('action') || '';

  // Check cache
  const cache = caches.default;
  const cached = await cache.match(c.req.raw);
  if (cached) return cached;

  const row = await c.env.DB.prepare('SELECT r2_key FROM packs WHERE id = ? AND published = 1').bind(packId).first<{ r2_key: string }>();
  if (!row) return c.json({ detail: 'Not found' }, 404);

  const obj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!obj) return c.json({ detail: 'Not found' }, 404);

  const zipData = await obj.arrayBuffer();
  const wavFiles = await listWavFiles(zipData, actionFilter || undefined);

  if (wavFiles.length === 0) {
    return c.json({ detail: 'No clips found' }, 404);
  }

  const chosen = wavFiles[Math.floor(Math.random() * wavFiles.length)];
  const wavData = await extractFile(zipData, chosen);

  const response = new Response(wavData, {
    headers: {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'public, max-age=3600', // Cache previews for 1 hour
    },
  });

  c.executionCtx.waitUntil(cache.put(c.req.raw, response.clone()));
  return response;
});

/** Download a published voice pack ZIP */
voicepackRoutes.get('/:packId/download-published', async (c) => {
  const packId = c.req.param('packId');

  const row = await c.env.DB.prepare('SELECT r2_key FROM packs WHERE id = ? AND published = 1').bind(packId).first<{ r2_key: string }>();
  if (!row) return c.json({ detail: 'Not found' }, 404);

  // Increment download counter
  await c.env.DB.prepare('UPDATE packs SET downloads = downloads + 1 WHERE id = ?').bind(packId).run();

  const obj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!obj) return c.json({ detail: 'Not found' }, 404);

  const headers: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="mewgenics_voicepack_${packId}.zip"`,
  };
  if (obj.customMetadata?.sha256) headers[SHA256_HEADER] = obj.customMetadata.sha256;

  return new Response(obj.body, { headers });
});

/** Delete a published voice pack (owner only) */
voicepackRoutes.delete('/:packId', async (c) => {
  let user;
  try {
    user = await requireUser(c);
  } catch {
    return c.json({ detail: 'Login required' }, 401);
  }

  const packId = c.req.param('packId');

  const row = await c.env.DB.prepare('SELECT steam_id, r2_key FROM packs WHERE id = ? AND published = 1')
    .bind(packId)
    .first<{ steam_id: string; r2_key: string }>();

  if (!row) return c.json({ detail: 'Voice pack not found' }, 404);
  if (row.steam_id !== user.steam_id) {
    return c.json({ detail: 'You can only delete your own voice packs' }, 403);
  }

  // Delete from D1 (CASCADE will clean up votes)
  await c.env.DB.prepare('DELETE FROM packs WHERE id = ?').bind(packId).run();

  // Delete from R2
  await c.env.PACKS_BUCKET.delete(row.r2_key);

  return c.json({ ok: true, id: packId });
});
