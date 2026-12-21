import { describe, it, expect } from 'vitest';
import { validateAudioClip } from '@/lib/audio';

function dummyBlob(size = 1000): Blob {
  return new Blob([new Uint8Array(size)], { type: 'audio/wav' });
}

describe('validateAudioClip', () => {
  it('accepts a valid clip within action limits', () => {
    const res = validateAudioClip(dummyBlob(), 0.8, 'Normal');
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it('rejects clips too short or above max duration', () => {
    expect(validateAudioClip(dummyBlob(), 0.05, 'Normal').valid).toBe(false);
    expect(validateAudioClip(dummyBlob(), 12, 'Normal').valid).toBe(false);
  });

  it('warns when exceeding action-specific durationMax', () => {
    const res = validateAudioClip(dummyBlob(), 5.0, 'Hit');
    expect(res.valid).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});
