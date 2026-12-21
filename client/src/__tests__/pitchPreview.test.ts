import { describe, it, expect } from 'vitest';
import { computeRandomPlaybackRate } from '@/lib/pitchPreview';

describe('computeRandomPlaybackRate', () => {
  it('returns 1.0 when maxSemitones is 0 or negative', () => {
    expect(computeRandomPlaybackRate(0, () => 0.9)).toBe(1);
    expect(computeRandomPlaybackRate(-3, () => 0.1)).toBe(1);
  });

  it('respects ±maxSemitones bounds', () => {
    expect(computeRandomPlaybackRate(5, () => 0)).toBeCloseTo(Math.pow(2, -5 / 12), 6);
    expect(computeRandomPlaybackRate(5, () => 0.5)).toBeCloseTo(1, 6);
    expect(computeRandomPlaybackRate(5, () => 1)).toBeCloseTo(Math.pow(2, 5 / 12), 6);
  });
});
