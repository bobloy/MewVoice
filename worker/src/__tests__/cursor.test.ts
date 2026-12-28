import { describe, it, expect } from 'vitest';
import { encodePackCursor, decodePackCursor } from '../lib/cursor';

describe('pack cursor', () => {
  it('round-trips newest cursor', () => {
    const c = { sort: 'newest' as const, createdAt: '2026-12-21T00:00:00.000Z', id: 'abc12345' };
    expect(decodePackCursor(encodePackCursor(c), 'newest')).toEqual(c);
  });

  it('round-trips top cursor with score', () => {
    const c = { sort: 'top' as const, createdAt: '2026-12-21T00:00:00.000Z', id: 'abc12345', score: 42 };
    expect(decodePackCursor(encodePackCursor(c), 'top')).toEqual(c);
  });

  it('round-trips downloads cursor with downloads count', () => {
    const c = {
      sort: 'downloads' as const,
      createdAt: '2026-12-21T00:00:00.000Z',
      id: 'abc12345',
      downloads: 128,
    };
    expect(decodePackCursor(encodePackCursor(c), 'downloads')).toEqual(c);
  });

  it('round-trips reversed (asc) cursors and rejects mismatched sort directions', () => {
    const ascNewest = {
      sort: 'newest' as const,
      order: 'asc' as const,
      createdAt: '2026-12-21T00:00:00.000Z',
      id: 'abc12345',
    };
    expect(decodePackCursor(encodePackCursor(ascNewest), 'newest', 'asc')).toEqual(ascNewest);
    expect(decodePackCursor(encodePackCursor(ascNewest), 'newest', 'desc')).toBeNull();

    const ascTop = {
      sort: 'top' as const,
      order: 'asc' as const,
      createdAt: '2026-12-21T00:00:00.000Z',
      id: 'abc12345',
      score: 3,
    };
    expect(decodePackCursor(encodePackCursor(ascTop), 'top', 'asc')).toEqual(ascTop);
    expect(decodePackCursor(encodePackCursor(ascTop), 'top', 'desc')).toBeNull();

    const ascDownloads = {
      sort: 'downloads' as const,
      order: 'asc' as const,
      createdAt: '2026-12-21T00:00:00.000Z',
      id: 'abc12345',
      downloads: 5,
    };
    expect(decodePackCursor(encodePackCursor(ascDownloads), 'downloads', 'asc')).toEqual(ascDownloads);
    expect(decodePackCursor(encodePackCursor(ascDownloads), 'downloads', 'desc')).toBeNull();

    const badOrder = btoa(
      JSON.stringify({ sort: 'newest', order: 'sideways', createdAt: '2026-12-21T00:00:00.000Z', id: 'a' }),
    );
    expect(decodePackCursor(badOrder, 'newest', 'desc')).toBeNull();
  });

  it('rejects malformed, mismatched-sort, or missing-metric cursors', () => {
    expect(decodePackCursor(null, 'newest')).toBeNull();
    expect(decodePackCursor('not-base64!!!', 'newest')).toBeNull();
    const newest = encodePackCursor({ sort: 'newest', createdAt: '2026-12-21T00:00:00.000Z', id: 'a' });
    expect(decodePackCursor(newest, 'top')).toBeNull();
    expect(decodePackCursor(newest, 'downloads')).toBeNull();
    const noScore = btoa(JSON.stringify({ sort: 'top', createdAt: '2026-12-21T00:00:00.000Z', id: 'a' }));
    expect(decodePackCursor(noScore, 'top')).toBeNull();
    const noDownloads = btoa(
      JSON.stringify({ sort: 'downloads', createdAt: '2026-12-21T00:00:00.000Z', id: 'a' }),
    );
    expect(decodePackCursor(noDownloads, 'downloads')).toBeNull();
  });
});
