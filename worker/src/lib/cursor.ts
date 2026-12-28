/**
 * Opaque keyset-pagination cursors for the community library listing.
 * Encoded as URL-safe base64 JSON so clients treat them as opaque tokens.
 */

export type PackSort = 'newest' | 'top' | 'downloads';

export interface PackCursor {
  sort: PackSort;
  createdAt: string;
  id: string;
  /** Present for the `top` sort. */
  score?: number;
  /** Present for the `downloads` sort. */
  downloads?: number;
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodePackCursor(cursor: PackCursor): string {
  return toBase64Url(JSON.stringify(cursor));
}

/**
 * Decode a cursor token. Returns null if it is malformed or was issued for a
 * different sort order than the one requested.
 */
export function decodePackCursor(raw: string | undefined | null, expectedSort: PackSort): PackCursor | null {
  if (!raw || raw.length > 512) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(raw)) as Partial<PackCursor>;
    if (parsed.sort !== expectedSort) return null;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') return null;
    if (expectedSort === 'top' && (typeof parsed.score !== 'number' || !Number.isFinite(parsed.score))) return null;
    if (expectedSort === 'downloads' && (typeof parsed.downloads !== 'number' || !Number.isFinite(parsed.downloads))) return null;
    return {
      sort: parsed.sort,
      createdAt: parsed.createdAt,
      id: parsed.id,
      ...(typeof parsed.score === 'number' && Number.isFinite(parsed.score) ? { score: parsed.score } : {}),
      ...(typeof parsed.downloads === 'number' && Number.isFinite(parsed.downloads)
        ? { downloads: parsed.downloads }
        : {}),
    };
  } catch {
    return null;
  }
}
