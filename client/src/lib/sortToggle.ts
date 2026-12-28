import type { LibraryFilters } from '@/types/voicepack';

export type LibrarySort = LibraryFilters['sort'];
export type LibrarySortOrder = LibraryFilters['order'];

/**
 * Compute the next { sort, order } when clicking a sort button:
 * - Clicking the active sort toggles desc <-> asc.
 * - Clicking a different sort switches to it in default desc order.
 */
export function toggleLibrarySort(
  currentSort: LibrarySort,
  currentOrder: LibrarySortOrder,
  clickedSort: LibrarySort,
): { sort: LibrarySort; order: LibrarySortOrder } {
  if (currentSort === clickedSort) {
    return { sort: clickedSort, order: currentOrder === 'desc' ? 'asc' : 'desc' };
  }
  return { sort: clickedSort, order: 'desc' };
}
