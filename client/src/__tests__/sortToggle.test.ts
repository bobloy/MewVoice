import { describe, it, expect } from 'vitest';
import { toggleLibrarySort } from '@/lib/sortToggle';

describe('toggleLibrarySort', () => {
  it('toggles desc <-> asc when clicking the currently active sort', () => {
    expect(toggleLibrarySort('newest', 'desc', 'newest')).toEqual({ sort: 'newest', order: 'asc' });
    expect(toggleLibrarySort('newest', 'asc', 'newest')).toEqual({ sort: 'newest', order: 'desc' });
    expect(toggleLibrarySort('top', 'desc', 'top')).toEqual({ sort: 'top', order: 'asc' });
    expect(toggleLibrarySort('downloads', 'desc', 'downloads')).toEqual({ sort: 'downloads', order: 'asc' });
    expect(toggleLibrarySort('downloads', 'asc', 'downloads')).toEqual({ sort: 'downloads', order: 'desc' });
  });

  it('switches to a different sort in default desc order even if current sort was reversed', () => {
    expect(toggleLibrarySort('newest', 'asc', 'top')).toEqual({ sort: 'top', order: 'desc' });
    expect(toggleLibrarySort('top', 'asc', 'downloads')).toEqual({ sort: 'downloads', order: 'desc' });
    expect(toggleLibrarySort('downloads', 'asc', 'newest')).toEqual({ sort: 'newest', order: 'desc' });
  });
});
