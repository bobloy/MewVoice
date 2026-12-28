import { describe, it, expect } from 'vitest';
import { pickRandomPreviewClip } from '@/lib/previewPicker';

describe('pickRandomPreviewClip', () => {
  it('returns null when pack has no clips or filtered action is empty', () => {
    expect(pickRandomPreviewClip({})).toBeNull();
    expect(pickRandomPreviewClip({ Normal: 0, Hit: -2, Angry: Number.NaN })).toBeNull();
    expect(pickRandomPreviewClip({ Normal: 3 }, 'Hit')).toBeNull();
  });

  it('picks across all categories weighted by clip count when no action filter is given', () => {
    const counts = { Normal: 2, Hit: 1, Angry: 2 };
    // VOICE_ACTIONS order starts with Normal (2), Hit (1), Angry (2) -> 5 total slots
    expect(pickRandomPreviewClip(counts, undefined, null, () => 0)).toEqual({ action: 'Normal', index: 0 });
    expect(pickRandomPreviewClip(counts, undefined, null, () => 0.25)).toEqual({ action: 'Normal', index: 1 });
    expect(pickRandomPreviewClip(counts, undefined, null, () => 0.45)).toEqual({ action: 'Hit', index: 0 });
    expect(pickRandomPreviewClip(counts, undefined, null, () => 0.65)).toEqual({ action: 'Angry', index: 0 });
    expect(pickRandomPreviewClip(counts, undefined, null, () => 0.99)).toEqual({ action: 'Angry', index: 1 });
  });

  it('picks only within the requested action category', () => {
    const counts = { Normal: 4, Hit: 3 };
    expect(pickRandomPreviewClip(counts, 'Hit', null, () => 0)).toEqual({ action: 'Hit', index: 0 });
    expect(pickRandomPreviewClip(counts, 'Hit', null, () => 0.5)).toEqual({ action: 'Hit', index: 1 });
    expect(pickRandomPreviewClip(counts, 'Hit', null, () => 0.99)).toEqual({ action: 'Hit', index: 2 });
  });

  it('avoids repeating the previous clip back-to-back when more than one candidate exists', () => {
    const counts = { Hit: 2 };
    expect(pickRandomPreviewClip(counts, 'Hit', { action: 'Hit', index: 0 }, () => 0)).toEqual({
      action: 'Hit',
      index: 1,
    });
    expect(pickRandomPreviewClip(counts, 'Hit', { action: 'Hit', index: 1 }, () => 0.99)).toEqual({
      action: 'Hit',
      index: 0,
    });

    // Across the whole pack too
    const multiCat = { Normal: 1, Hit: 1 };
    expect(pickRandomPreviewClip(multiCat, undefined, { action: 'Normal', index: 0 }, () => 0)).toEqual({
      action: 'Hit',
      index: 0,
    });
  });

  it('repeats gracefully when only one clip exists in the scope', () => {
    expect(pickRandomPreviewClip({ Sing: 1 }, 'Sing', { action: 'Sing', index: 0 }, () => 0)).toEqual({
      action: 'Sing',
      index: 0,
    });
  });
});
