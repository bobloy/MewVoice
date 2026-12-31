import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, PackRowWithVote } from '../types';
import { VALID_ACTIONS, RECOMMENDED_CLIPS, packRowToMeta } from '../types';
import { validateWav } from '../lib/wav';
import {
  buildVoicePackZip,
  extractRandomPreviewWav,
  MEWVOICE_TOOL_VERSION,
  MAX_PACK_ZIP_BYTES,
} from '../lib/zip';
import { randomHex, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { getCurrentUser, requireUser } from './auth';
import { rateLimit, getClientIp } from '../lib/rateLimit';
import { encodePackCursor, decodePackCursor, type PackSort, type PackSortOrder } from '../lib/cursor';

export const voicepackRoutes = new Hono<{ Bindings: Env }>();

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_CLIP_COUNT = 100;
const MAX_TOTAL_WAV_BYTES = 40 * 1024 * 1024; // 40 MB
const DOWNLOAD_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
const SHA256_HEADER = 'X-MewVoice-SHA256';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_PACK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const VALID_ACTION_SET = new Set<string>(VALID_ACTIONS);
const VALID_ACTION_CANONICAL = new Map<string, string>(
  VALID_ACTIONS.map((a) => [a.toLowerCase(), a]),
);

/** Read a ReadableStream into a Uint8Array, aborting immediately if byte count exceeds maxBytes. */
async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/** Extract a single optional string field from FormData; fails if duplicated or non-string (e.g. File). */
function getSingleStringField(
  fd: FormData,
  field: string,
  defaultValue: string,
): { ok: true; value: string } | { ok: false } {
  const values = fd.getAll(field);
  if (values.length === 0) return { ok: true, value: defaultValue };
  if (values.length > 1) return { ok: false };
  if (typeof values[0] !== 'string') return { ok: false };
  return { ok: true, value: values[0] };
}

/** Parse CACHE_TTL_SECONDS accurately, honoring explicit '0' to disable caching. */
function parseCacheTtlSeconds(raw: string | undefined, defaultTtl = 60): number {
  if (raw === undefined || raw.trim() === '') return defaultTtl;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) return defaultTtl;
  return Math.max(0, parsed);
}

/** Escape SQL LIKE wildcards (%, _, \) when paired with ESCAPE '\'. */
function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

/** Clone a Response for caches.default without request-specific CORS or cookie headers. */
function cloneForCache(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const key of [...headers.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith('access-control-') || lower === 'set-cookie' || lower === 'vary') {
      headers.delete(key);
    }
  }
  return new Response(response.clone().body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Return a mutable Response copy from a caches.default hit so outer middleware can attach headers. */
function mutableFromCached(cached: Response): Response {
  return new Response(cached.body, {
    status: cached.status,
    statusText: cached.statusText,
    headers: new Headers(cached.headers),
  });
}

/**
 * Serve an R2 pack ZIP with guaranteed 64-hex X-MewVoice-SHA256.
 * For legacy pre-v0.4.0 objects lacking valid customMetadata.sha256, reads bytes bounded
 * by MAX_PACK_ZIP_BYTES, computes SHA-256, and backfills R2 metadata via waitUntil.
 */
async function servePackZipWithSha256(
  c: Context<{ Bindings: Env }>,
  r2Key: string,
  packId: string,
  extraHeaders?: Record<string, string>,
): Promise<Response | null> {
  const obj = await c.env.PACKS_BUCKET.get(r2Key);
  if (!obj) return null;

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="mewgenics_voicepack_${packId}.zip"`,
    ...extraHeaders,
  };

  const existingSha = obj.customMetadata?.sha256?.toLowerCase();
  if (existingSha && SHA256_HEX_RE.test(existingSha)) {
    baseHeaders[SHA256_HEADER] = existingSha;
    return new Response(obj.body, { headers: baseHeaders });
  }

  // Legacy object without valid sha256 customMetadata: compute bounded and backfill
  if (typeof obj.size === 'number' && obj.size > MAX_PACK_ZIP_BYTES) {
    return c.json({ detail: 'Voice pack exceeds maximum allowed size' }, 500);
  }

  const bytes = await readStreamWithLimit(obj.body, MAX_PACK_ZIP_BYTES);
  if (!bytes) {
    return c.json({ detail: 'Voice pack exceeds maximum allowed size' }, 500);
  }

  const computedSha = await sha256Hex(bytes);
  baseHeaders[SHA256_HEADER] = computedSha;

  const backfillBytes = bytes.slice();
  c.executionCtx.waitUntil(
    c.env.PACKS_BUCKET.put(r2Key, backfillBytes, {
      httpMetadata: obj.httpMetadata ?? { contentType: 'application/zip' },
      customMetadata: {
        ...(obj.customMetadata ?? {}),
        sha256: computedSha,
      },
    }).catch(() => {
      // Best-effort backfill; response already carries the computed SHA-256
    }),
  );

  return new Response(bytes, { headers: baseHeaders });
}

/** Build a voice pack from uploaded WAV clips */
voicepackRoutes.post('/build', rateLimit({ bucket: 'build', limit: 10, windowMs: 10 * 60_000 }), async (c) => {
  const rawContentLength = c.req.header('content-length');
  if (rawContentLength !== undefined) {
    const contentLength = Number(rawContentLength);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_UPLOAD_BYTES) {
      return c.json({ detail: 'Upload too large (max 50 MB)' }, 413);
    }
  }

  // Enforce actual streamed byte limit regardless of Content-Length header
  const rawBytes = await readStreamWithLimit(c.req.raw.body, MAX_UPLOAD_BYTES);
  if (!rawBytes) {
    return c.json({ detail: 'Upload too large (max 50 MB)' }, 413);
  }

  const contentType = c.req.header('content-type') || '';
  let formData: FormData;
  try {
    formData = await new Response(rawBytes, {
      headers: { 'Content-Type': contentType },
    }).formData();
  } catch {
    return c.json({ detail: 'Invalid multipart form data' }, 400);
  }

  // Validate text fields strictly before WAV validation, ZIP build, or R2 upload
  const nameField = getSingleStringField(formData, 'name', '');
  const authorField = getSingleStringField(formData, 'author', '');
  const genderField = getSingleStringField(formData, 'gender', 'male');
  const descriptionField = getSingleStringField(formData, 'description', '');

  if (!nameField.ok || !authorField.ok || !genderField.ok || !descriptionField.ok) {
    return c.json({ detail: 'Metadata fields must be strings' }, 400);
  }

  const name = nameField.value;
  const author = authorField.value;
  const gender = genderField.value;
  const description = descriptionField.value;

  if (name.length > 50) return c.json({ detail: 'Pack name must be 50 characters or less' }, 400);
  if (description.length > 200) return c.json({ detail: 'Description must be 200 characters or less' }, 400);
  if (author.length > 50) return c.json({ detail: 'Author must be 50 characters or less' }, 400);
  if (!name.trim()) return c.json({ detail: 'Pack name is required' }, 400);
  if (gender !== 'male' && gender !== 'female') {
    return c.json({ detail: 'Gender must be "male" or "female"' }, 400);
  }

  // Parse clips and actions
  const clipFiles = formData.getAll('clips');
  const clipActions = formData.getAll('clip_actions');

  if (clipFiles.length !== clipActions.length) {
    return c.json({ detail: 'clips and clip_actions count mismatch' }, 400);
  }
  if (clipFiles.length === 0) {
    return c.json({ detail: 'No clips provided' }, 400);
  }
  if (clipFiles.length > MAX_CLIP_COUNT) {
    return c.json({ detail: `Too many clips (max ${MAX_CLIP_COUNT})` }, 400);
  }

  for (const a of clipActions) {
    if (typeof a !== 'string' || !VALID_ACTION_SET.has(a)) {
      return c.json({ detail: `Invalid action: ${String(a)}` }, 400);
    }
  }

  // Generate 128-bit build ID, <=64-char Desktop-compatible packName, and 256-bit claimToken
  const buildId = crypto.randomUUID();
  let safeName = name
    .toLowerCase()
    .replace(/ /g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  if (!safeName) safeName = 'custom';
  const packName = `custom_${safeName}_${buildId.slice(0, 8)}`;

  // Group clips by action, enforce total WAV byte cap, and validate WAV headers
  const actionClips: Record<string, { index: number; data: ArrayBuffer }[]> = {};
  const clipCounts: Record<string, number> = {};
  let totalWavBytes = 0;

  for (let i = 0; i < clipFiles.length; i++) {
    const file = clipFiles[i];
    const action = clipActions[i] as string;

    if (!(file instanceof File)) {
      return c.json({ detail: `Clip ${i} is not a file` }, 400);
    }

    if (totalWavBytes + file.size > MAX_TOTAL_WAV_BYTES) {
      return c.json({ detail: 'Total WAV size exceeds maximum allowed (40 MB)' }, 413);
    }

    const data = await file.arrayBuffer();
    totalWavBytes += data.byteLength;
    if (totalWavBytes > MAX_TOTAL_WAV_BYTES) {
      return c.json({ detail: 'Total WAV size exceeds maximum allowed (40 MB)' }, 413);
    }

    try {
      validateWav(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid WAV';
      return c.json({ detail: `${action} clip ${(actionClips[action]?.length || 0) + 1}: ${msg}` }, 422);
    }

    if (!actionClips[action]) actionClips[action] = [];
    actionClips[action].push({ index: actionClips[action].length + 1, data });
  }

  for (const [action, clips] of Object.entries(actionClips)) {
    clipCounts[action] = clips.length;
  }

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

  // Generate claim token + optional creator steam_id binding
  const claimToken = randomHex(32); // 256-bit random token
  const claimTokenHash = await sha256Hex(new TextEncoder().encode(claimToken));
  const currentUser = await getCurrentUser(c);
  const creatorSteamId = currentUser?.steam_id ?? null;

  // Upload to R2 (with a checksum clients can verify after download)
  const sha256 = await sha256Hex(zipBuffer);
  const r2Key = `builds/${buildId}.zip`;
  await c.env.PACKS_BUCKET.put(r2Key, zipBuffer, {
    httpMetadata: { contentType: 'application/zip' },
    customMetadata: { sha256 },
  });

  // Store build metadata in D1 (unpublished); delete R2 object if D1 insert fails
  try {
    await c.env.DB.prepare(
      `INSERT INTO packs (id, name, author, gender, description, clip_counts, created_at, steam_id, r2_key, published, claim_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
      .bind(
        buildId,
        name,
        author,
        gender,
        description,
        JSON.stringify(clipCounts),
        metadata.created_at,
        creatorSteamId,
        r2Key,
        claimTokenHash,
      )
      .run();
  } catch {
    await c.env.PACKS_BUCKET.delete(r2Key).catch(() => {});
    return c.json({ detail: 'Failed to save build metadata' }, 500);
  }

  c.header('Cache-Control', 'private, no-store');
  return c.json({
    id: buildId,
    packName,
    downloadUrl: `/api/voicepacks/${buildId}/download`,
    tool_version: MEWVOICE_TOOL_VERSION,
    sha256,
    claimToken,
  });
});

/** Download a built (unpublished) voice pack ZIP */
voicepackRoutes.get(
  '/:buildId/download',
  rateLimit({ bucket: 'download-build', limit: 30, windowMs: 60_000 }),
  async (c) => {
    const buildId = c.req.param('buildId');
    if (!SAFE_PACK_ID_RE.test(buildId)) {
      return c.json({ detail: 'Voice pack not found' }, 404);
    }

    // Restrict to unpublished builds created within the last 7 days.
    const row = await c.env.DB.prepare(
      `SELECT r2_key FROM packs
       WHERE id = ? AND published = 0
         AND created_at > datetime('now', '-7 days')`,
    )
      .bind(buildId)
      .first<{ r2_key: string }>();

    if (!row) {
      const publishedRow = await c.env.DB.prepare(
        'SELECT id FROM packs WHERE id = ? AND published = 1',
      )
        .bind(buildId)
        .first<{ id: string }>();
      if (publishedRow) {
        return c.redirect(`/api/voicepacks/${buildId}/download-published`, 302);
      }
      return c.json({ detail: 'Voice pack not found' }, 404);
    }

    const res = await servePackZipWithSha256(c, row.r2_key, buildId, {
      'Cache-Control': 'private, no-store',
    });
    if (!res) return c.json({ detail: 'Voice pack not found' }, 404);
    return res;
  },
);

/** Publish a built voice pack to the community library */
voicepackRoutes.post('/:buildId/publish', rateLimit({ bucket: 'publish', limit: 10, windowMs: 10 * 60_000 }), async (c) => {
  let user;
  try {
    user = await requireUser(c);
  } catch {
    return c.json({ detail: 'Login required' }, 401);
  }

  const buildId = c.req.param('buildId');
  if (!SAFE_PACK_ID_RE.test(buildId)) {
    return c.json({ detail: 'Build not found' }, 404);
  }

  const row = await c.env.DB.prepare(
    `SELECT r2_key, steam_id, claim_token_hash
     FROM packs
     WHERE id = ? AND published = 0 AND created_at > datetime('now', '-7 days')`,
  )
    .bind(buildId)
    .first<{ r2_key: string; steam_id: string | null; claim_token_hash: string | null }>();
  if (!row) return c.json({ detail: 'Build not found' }, 404);

  // Extract claimToken from X-Build-Token header or JSON body { claimToken }
  let providedToken = c.req.header('X-Build-Token')?.trim() || '';
  if (!providedToken) {
    const ct = c.req.header('Content-Type') || '';
    if (ct.toLowerCase().startsWith('application/json')) {
      try {
        const parsed = await c.req.json<unknown>();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const maybeToken = (parsed as Record<string, unknown>).claimToken;
          if (typeof maybeToken === 'string') {
            providedToken = maybeToken.trim();
          }
        }
      } catch {
        // Ignore malformed/empty JSON body; ownership check below will fail closed if unauthorized
      }
    }
  }

  let authorized = false;
  if (row.claim_token_hash && providedToken) {
    const providedHash = await sha256Hex(new TextEncoder().encode(providedToken));
    if (timingSafeEqual(providedHash, row.claim_token_hash)) {
      authorized = true;
    }
  }
  if (!authorized && row.steam_id !== null && row.steam_id === user.steam_id) {
    authorized = true;
  }
  if (!authorized) {
    return c.json({ detail: 'Not authorized to publish this build' }, 403);
  }

  // Copy from builds/ to library/ in R2 by streaming the body
  const buildObj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!buildObj) return c.json({ detail: 'Build not found in storage' }, 404);

  const libraryKey = `library/${buildId}.zip`;
  await c.env.PACKS_BUCKET.put(libraryKey, buildObj.body, {
    httpMetadata: buildObj.httpMetadata,
    customMetadata: buildObj.customMetadata,
  });

  // Atomically guard publish transition so concurrent publishes cannot double-publish
  const updateResult = await c.env.DB.prepare(
    `UPDATE packs
     SET published = 1, score = 1, r2_key = ?, steam_id = ?, steam_name = ?, steam_avatar = ?, claim_token_hash = NULL
     WHERE id = ? AND published = 0`,
  )
    .bind(libraryKey, user.steam_id, user.persona_name, user.avatar_url, buildId)
    .run();

  if ((updateResult.meta?.changes ?? 1) !== 1) {
    return c.json({ detail: 'Build has already been published' }, 409);
  }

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
voicepackRoutes.get('/', rateLimit({ bucket: 'list', limit: 120, windowMs: 60_000 }), async (c) => {
  const user = await getCurrentUser(c);

  const offset = Math.max(0, parseInt(c.req.query('offset') || '0', 10) || 0);
  const limit = Math.min(100, Math.max(1, parseInt(c.req.query('limit') || '20', 10) || 20));
  const sortRaw = c.req.query('sort') || 'newest';
  const sort: PackSort =
    sortRaw === 'top' ? 'top' : sortRaw === 'downloads' ? 'downloads' : 'newest';
  const orderRaw = c.req.query('order') || 'desc';
  const order: PackSortOrder = orderRaw === 'asc' ? 'asc' : 'desc';
  const cursorRaw = c.req.query('cursor');
  const cursor = decodePackCursor(cursorRaw, sort, order);
  const q = (c.req.query('q') || '').slice(0, 100);
  const genderRaw = c.req.query('gender') || 'all';
  const gender = ['male', 'female', 'all'].includes(genderRaw) ? genderRaw : 'all';
  const minScore = parseInt(c.req.query('minScore') || '0', 10) || 0;
  const hasRecommended = c.req.query('hasRecommended') === 'true';
  const authorFilter = c.req.query('author') || '';

  const cacheTtl = parseCacheTtlSeconds(c.env.CACHE_TTL_SECONDS, 60);
  const cache = caches.default;

  // Build canonical normalized cache key with allowlisted parameters only
  const reqUrl = new URL(c.req.url);
  const normalizedUrl = new URL(reqUrl.pathname, reqUrl.origin);
  normalizedUrl.searchParams.set('offset', String(offset));
  normalizedUrl.searchParams.set('limit', String(limit));
  normalizedUrl.searchParams.set('sort', sort);
  if (order === 'asc') normalizedUrl.searchParams.set('order', 'asc');
  if (cursor && cursorRaw) normalizedUrl.searchParams.set('cursor', cursorRaw);
  if (q) normalizedUrl.searchParams.set('q', q);
  normalizedUrl.searchParams.set('gender', gender);
  normalizedUrl.searchParams.set('minScore', String(minScore));
  if (hasRecommended) normalizedUrl.searchParams.set('hasRecommended', 'true');
  if (authorFilter) normalizedUrl.searchParams.set('author', authorFilter);
  const cacheKey = new Request(normalizedUrl.toString(), { method: 'GET' });

  if (!user && cacheTtl > 0) {
    const cached = await cache.match(cacheKey);
    if (cached) return mutableFromCached(cached);
  }

  // Build dynamic WHERE clause
  const conditions: string[] = ['p.published = 1'];
  const params: (string | number)[] = [];

  if (q) {
    const pattern = `%${escapeLikePattern(q)}%`;
    conditions.push(
      "(p.name LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\' OR p.steam_name LIKE ? ESCAPE '\\' OR p.author LIKE ? ESCAPE '\\')",
    );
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

  if (hasRecommended) {
    for (const [action, rec] of Object.entries(RECOMMENDED_CLIPS)) {
      conditions.push(`COALESCE(CAST(json_extract(p.clip_counts, '$.${action}') AS INTEGER), 0) >= ?`);
      params.push(rec);
    }
  }

  const whereClause = conditions.join(' AND ');
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const cmp = order === 'asc' ? '>' : '<';
  const orderClause =
    sort === 'top'
      ? `p.score ${dir}, p.created_at ${dir}, p.id ${dir}`
      : sort === 'downloads'
        ? `p.downloads ${dir}, p.created_at ${dir}, p.id ${dir}`
        : `p.created_at ${dir}, p.id ${dir}`;

  // Count total matching (before the keyset condition so `total` stays stable across pages)
  const countResult = await c.env.DB.prepare(`SELECT COUNT(*) as total FROM packs p WHERE ${whereClause}`)
    .bind(...params)
    .first<{ total: number }>();
  const total = countResult?.total || 0;

  // Keyset pagination
  const pageParams = [...params];
  let pageWhere = whereClause;
  if (cursor) {
    if (sort === 'top') {
      pageWhere += ` AND (p.score ${cmp} ? OR (p.score = ? AND (p.created_at ${cmp} ? OR (p.created_at = ? AND p.id ${cmp} ?))))`;
      pageParams.push(cursor.score as number, cursor.score as number, cursor.createdAt, cursor.createdAt, cursor.id);
    } else if (sort === 'downloads') {
      pageWhere += ` AND (p.downloads ${cmp} ? OR (p.downloads = ? AND (p.created_at ${cmp} ? OR (p.created_at = ? AND p.id ${cmp} ?))))`;
      pageParams.push(
        cursor.downloads as number,
        cursor.downloads as number,
        cursor.createdAt,
        cursor.createdAt,
        cursor.id,
      );
    } else {
      pageWhere += ` AND (p.created_at ${cmp} ? OR (p.created_at = ? AND p.id ${cmp} ?))`;
      pageParams.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
  }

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
        ...(order === 'asc' ? { order: 'asc' as const } : {}),
        createdAt: lastRow.created_at,
        id: lastRow.id,
        ...(sort === 'top' ? { score: lastRow.score } : {}),
        ...(sort === 'downloads' ? { downloads: lastRow.downloads } : {}),
      })
    : null;

  const packs = pageRows.map(packRowToMeta);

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

  if (!user && cacheTtl > 0) {
    response.headers.set('Cache-Control', `public, max-age=${cacheTtl}`);
    c.executionCtx.waitUntil(cache.put(cacheKey, cloneForCache(response)));
  } else if (!user) {
    response.headers.set('Cache-Control', 'no-store');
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

  const contentType = c.req.header('Content-Type') || '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return c.json({ detail: 'Content-Type must be application/json' }, 415);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ detail: 'Invalid JSON body' }, 400);
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return c.json({ detail: 'Request body must be a JSON object' }, 400);
  }

  const vote = (rawBody as Record<string, unknown>).vote;
  if (vote !== 1 && vote !== -1 && vote !== 0) {
    return c.json({ detail: 'Vote must be 1, -1, or 0' }, 400);
  }

  const packId = c.req.param('packId');
  if (!SAFE_PACK_ID_RE.test(packId)) {
    return c.json({ detail: 'Voice pack not found' }, 404);
  }

  const pack = await c.env.DB.prepare('SELECT id FROM packs WHERE id = ? AND published = 1')
    .bind(packId)
    .first();
  if (!pack) return c.json({ detail: 'Voice pack not found' }, 404);

  // Atomically update vote and recalculate packs.score in a single D1 batch transaction
  const voteStmt =
    vote === 0
      ? c.env.DB.prepare('DELETE FROM votes WHERE pack_id = ? AND steam_id = ?').bind(packId, user.steam_id)
      : c.env.DB.prepare('INSERT OR REPLACE INTO votes (pack_id, steam_id, vote) VALUES (?, ?, ?)').bind(
          packId,
          user.steam_id,
          vote,
        );

  const updateScoreStmt = c.env.DB.prepare(
    'UPDATE packs SET score = (SELECT COALESCE(SUM(vote), 0) FROM votes WHERE pack_id = ?) WHERE id = ?',
  ).bind(packId, packId);

  const readScoreStmt = c.env.DB.prepare('SELECT score FROM packs WHERE id = ?').bind(packId);

  const batchResults = await c.env.DB.batch([voteStmt, updateScoreStmt, readScoreStmt]);
  const scoreRows = (batchResults[2]?.results ?? []) as Array<{ score: number }>;
  const newScore = scoreRows[0]?.score ?? 0;

  return c.json({ score: newScore, userVote: vote });
});

/** Safely parse a D1 clip_counts JSON string into a canonical action -> non-negative integer map. */
function parseClipCountsJson(raw: string | null | undefined): Record<string, number> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out: Record<string, number> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const canonical = VALID_ACTION_CANONICAL.get(key.toLowerCase());
      if (canonical && typeof val === 'number' && Number.isInteger(val) && val >= 0) {
        out[canonical] = Math.min(val, MAX_CLIP_COUNT);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Preview a WAV clip from a published pack (random, or deterministic by action + bounded index) */
voicepackRoutes.get('/:packId/preview', rateLimit({ bucket: 'preview', limit: 120, windowMs: 60_000 }), async (c) => {
  const packId = c.req.param('packId');
  if (!SAFE_PACK_ID_RE.test(packId)) {
    return c.json({ detail: 'Not found' }, 404);
  }

  const rawAction = c.req.query('action') || '';
  let validatedAction: string | undefined;
  if (rawAction) {
    validatedAction = VALID_ACTION_CANONICAL.get(rawAction.toLowerCase());
    if (!validatedAction) {
      return c.json({ detail: 'Invalid action' }, 400);
    }
  }

  const rawIndex = c.req.query('index');
  let validatedIndex: number | undefined;
  if (rawIndex !== undefined && rawIndex !== '') {
    if (!validatedAction) {
      return c.json({ detail: 'Action is required when specifying clip index' }, 400);
    }
    if (!/^\d{1,3}$/.test(rawIndex)) {
      return c.json({ detail: 'Invalid clip index' }, 400);
    }
    const parsedIndex = Number.parseInt(rawIndex, 10);
    if (parsedIndex < 0 || parsedIndex >= MAX_CLIP_COUNT) {
      return c.json({ detail: 'Invalid clip index' }, 400);
    }
    validatedIndex = parsedIndex;
  }

  // Normalize cache key: origin + pathname + validated action + validated index only (ignores _t and unknown params)
  const reqUrl = new URL(c.req.url);
  const cacheUrl = new URL(reqUrl.pathname, reqUrl.origin);
  if (validatedAction) {
    cacheUrl.searchParams.set('action', validatedAction);
  }
  if (validatedIndex !== undefined) {
    cacheUrl.searchParams.set('index', String(validatedIndex));
  }
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });

  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) return mutableFromCached(cached);

  const row = await c.env.DB.prepare('SELECT r2_key, clip_counts FROM packs WHERE id = ? AND published = 1')
    .bind(packId)
    .first<{ r2_key: string; clip_counts?: string }>();
  if (!row) return c.json({ detail: 'Not found' }, 404);

  if (validatedAction && validatedIndex !== undefined) {
    const clipCounts = parseClipCountsJson(row.clip_counts);
    if (clipCounts && validatedIndex >= (clipCounts[validatedAction] ?? 0)) {
      return c.json({ detail: 'No clips found' }, 404);
    }
  }

  const obj = await c.env.PACKS_BUCKET.get(row.r2_key);
  if (!obj) return c.json({ detail: 'Not found' }, 404);

  if (typeof obj.size === 'number' && obj.size > MAX_PACK_ZIP_BYTES) {
    return c.json({ detail: 'Pack exceeds maximum allowed size' }, 422);
  }

  const zipBytes = await readStreamWithLimit(obj.body, MAX_PACK_ZIP_BYTES);
  if (!zipBytes) {
    return c.json({ detail: 'Pack exceeds maximum allowed size' }, 422);
  }

  let wavData: ArrayBuffer | null;
  try {
    wavData = await extractRandomPreviewWav(zipBytes.buffer, validatedAction, validatedIndex);
  } catch {
    return c.json({ detail: 'Unable to extract preview clip' }, 422);
  }

  if (!wavData) {
    return c.json({ detail: 'No clips found' }, 404);
  }

  const response = new Response(wavData, {
    headers: {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'public, max-age=3600',
    },
  });

  c.executionCtx.waitUntil(cache.put(cacheKey, cloneForCache(response)));
  return response;
});

/** Download a published voice pack ZIP */
voicepackRoutes.get(
  '/:packId/download-published',
  rateLimit({ bucket: 'download-published', limit: 60, windowMs: 60_000 }),
  async (c) => {
    const packId = c.req.param('packId');
    if (!SAFE_PACK_ID_RE.test(packId)) {
      return c.json({ detail: 'Not found' }, 404);
    }

    const row = await c.env.DB.prepare('SELECT r2_key FROM packs WHERE id = ? AND published = 1')
      .bind(packId)
      .first<{ r2_key: string }>();
    if (!row) return c.json({ detail: 'Not found' }, 404);

    const res = await servePackZipWithSha256(c, row.r2_key, packId, {
      'Cache-Control': 'private, no-store',
    });
    if (!res) return c.json({ detail: 'Not found' }, 404);

    if (c.req.method === 'GET' && res.ok) {
      const isHttpsOrigin = (c.env.SITE_ORIGIN || '').startsWith('https://');
      const ip = getClientIp(c.req.raw.headers, isHttpsOrigin);
      const clientHash = await sha256Hex(
        new TextEncoder().encode(`download-dedupe-v1:${c.env.JWT_SECRET}:${ip}`),
      );
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresIso = new Date(nowMs + DOWNLOAD_DEDUPE_WINDOW_MS).toISOString();

      const counted = await c.env.DB.prepare(
        `INSERT INTO download_events (pack_id, client_hash, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT (pack_id, client_hash) DO UPDATE
           SET expires_at = excluded.expires_at
           WHERE download_events.expires_at <= ?
         RETURNING 1 as counted`,
      )
        .bind(packId, clientHash, expiresIso, nowIso)
        .first<{ counted: number }>();

      if (counted?.counted === 1) {
        await c.env.DB.prepare('UPDATE packs SET downloads = downloads + 1 WHERE id = ?').bind(packId).run();
      }
    }

    return res;
  },
);

/** Delete a published voice pack (owner only) */
voicepackRoutes.delete('/:packId', rateLimit({ bucket: 'delete', limit: 30, windowMs: 60_000 }), async (c) => {
  let user;
  try {
    user = await requireUser(c);
  } catch {
    return c.json({ detail: 'Login required' }, 401);
  }

  const packId = c.req.param('packId');
  if (!SAFE_PACK_ID_RE.test(packId)) {
    return c.json({ detail: 'Voice pack not found' }, 404);
  }

  const row = await c.env.DB.prepare('SELECT steam_id, r2_key, clip_counts FROM packs WHERE id = ? AND published = 1')
    .bind(packId)
    .first<{ steam_id: string; r2_key: string; clip_counts?: string }>();

  if (!row) return c.json({ detail: 'Voice pack not found' }, 404);
  if (row.steam_id !== user.steam_id) {
    return c.json({ detail: 'You can only delete your own voice packs' }, 403);
  }

  // Delete from D1 (CASCADE will clean up votes)
  await c.env.DB.prepare('DELETE FROM packs WHERE id = ?').bind(packId).run();

  // Delete from R2
  await c.env.PACKS_BUCKET.delete(row.r2_key);

  // Evict all normalized preview cache keys for this pack (base, per-action, and indexed clips)
  const cache = caches.default;
  if (cache && typeof cache.delete === 'function') {
    const origin = new URL(c.req.url).origin;
    const previewBase = `${origin}/api/voicepacks/${packId}/preview`;
    const clipCounts = parseClipCountsJson(row.clip_counts);
    const previewUrls = [
      previewBase,
      ...VALID_ACTIONS.map((action) => `${previewBase}?action=${action}`),
    ];
    if (clipCounts) {
      for (const action of VALID_ACTIONS) {
        const count = clipCounts[action] ?? 0;
        for (let i = 0; i < count; i++) {
          previewUrls.push(`${previewBase}?action=${action}&index=${i}`);
        }
      }
    }
    c.executionCtx.waitUntil(
      Promise.all(
        previewUrls.map((url) =>
          cache.delete(new Request(url, { method: 'GET' })).catch(() => false),
        ),
      ),
    );
  }

  return c.json({ ok: true, id: packId });
});
