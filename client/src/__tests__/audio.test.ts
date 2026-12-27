import { describe, it, expect, vi, afterEach } from 'vitest';
import { validateAudioClip, decodeAudio } from '@/lib/audio';
import { convertToGameWav } from '@/lib/audioConverter';
import { playWithRandomPitch } from '@/lib/pitchPreview';
import { AUDIO_REQUIREMENTS } from '@/types/voicepack';

function dummyBlob(size = 1000, type = 'audio/wav'): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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

  it('rejects unknown, zero, negative, or non-finite duration', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const res = validateAudioClip(dummyBlob(), bad, 'Normal');
      expect(res.valid).toBe(false);
      expect(res.errors).toContain(
        'Could not read audio duration (unsupported or corrupted file)',
      );
    }
  });

  it('checks 5 MB file size limit before duration check', () => {
    const oversized = dummyBlob(AUDIO_REQUIREMENTS.maxClipBytes + 1);
    const withBadDuration = validateAudioClip(oversized, 0, 'Normal');
    expect(withBadDuration.valid).toBe(false);
    expect(withBadDuration.errors[0]).toMatch(/File too large/i);
    expect(withBadDuration.errors).toContain(
      'Could not read audio duration (unsupported or corrupted file)',
    );

    const withGoodDuration = validateAudioClip(oversized, 1.0, 'Normal');
    expect(withGoodDuration.valid).toBe(false);
    expect(withGoodDuration.errors).toHaveLength(1);
    expect(withGoodDuration.errors[0]).toMatch(/File too large/i);
  });

  it('warns when exceeding action-specific durationMax', () => {
    const res = validateAudioClip(dummyBlob(), 5.0, 'Hit');
    expect(res.valid).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

describe('decode guards', () => {
  it('rejects blobs larger than 10 MB before touching AudioContext', async () => {
    const audioContextCtor = vi.fn();
    vi.stubGlobal('AudioContext', audioContextCtor);

    const oversized = {
      size: AUDIO_REQUIREMENTS.maxDecodeBytes + 1,
      arrayBuffer: vi.fn(),
    } as unknown as Blob;

    await expect(decodeAudio(oversized)).rejects.toThrow(/too large/i);
    await expect(convertToGameWav(oversized)).rejects.toThrow(/too large/i);
    await expect(playWithRandomPitch(oversized)).rejects.toThrow(/too large/i);
    expect(audioContextCtor).not.toHaveBeenCalled();
  });

  it('rejects decoded audio longer than 60s before constructing OfflineAudioContext', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const decodeAudioData = vi.fn().mockResolvedValue({
      duration: 61,
      numberOfChannels: 2,
      sampleRate: 48000,
    });
    const offlineCtor = vi.fn();

    vi.stubGlobal(
      'AudioContext',
      vi.fn(function AudioContextMock() {
        return { decodeAudioData, close };
      }),
    );
    vi.stubGlobal('OfflineAudioContext', offlineCtor);

    await expect(decodeAudio(dummyBlob(64))).rejects.toThrow(/60s/);
    expect(close).toHaveBeenCalledTimes(1);
    expect(offlineCtor).not.toHaveBeenCalled();
  });
});
