import { describe, it, expect } from 'vitest';
import { measureIntegratedLufs, normalizeToLufs, encodeWavBuffer } from '@/lib/pcmProcessor';

function sine(freq: number, durationSec: number, amp: number, sampleRate = 44100): Float32Array {
  const n = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

describe('pcmProcessor', () => {
  it('returns -Infinity LUFS for silence', () => {
    expect(measureIntegratedLufs(new Float32Array(44100))).toBe(-Infinity);
    expect(measureIntegratedLufs(new Float32Array(0))).toBe(-Infinity);
  });

  it('measures reasonable LUFS for a 1 kHz sine wave and handles short clips', () => {
    const full = sine(1000, 1.0, 0.5);
    const lufs = measureIntegratedLufs(full);
    // 1 kHz sine at -6 dBFS peak ≈ -9 dBFS RMS ≈ -9 to -6 LUFS with K-weighting
    expect(lufs).toBeGreaterThan(-12);
    expect(lufs).toBeLessThan(-5);

    const short = sine(1000, 0.15, 0.2);
    const shortLufs = measureIntegratedLufs(short);
    expect(Number.isFinite(shortLufs)).toBe(true);
  });

  it('normalizes quiet and loud signals toward target LUFS without exceeding peak ceiling', () => {
    const quiet = sine(1000, 1.0, 0.05);
    const normQuiet = normalizeToLufs(quiet, -16, -1.0);
    expect(measureIntegratedLufs(normQuiet)).toBeCloseTo(-16, 0);

    const loud = sine(1000, 1.0, 0.9);
    const normLoud = normalizeToLufs(loud, -16, -1.0);
    expect(measureIntegratedLufs(normLoud)).toBeCloseTo(-16, 0);

    // Extremely high target should be capped by peak ceiling (-1 dBFS ≈ 0.891)
    const capped = normalizeToLufs(sine(1000, 1.0, 0.5), 0, -1.0);
    let maxPeak = 0;
    for (let i = 0; i < capped.length; i++) maxPeak = Math.max(maxPeak, Math.abs(capped[i]));
    expect(maxPeak).toBeLessThanOrEqual(0.892);
  });

  it('encodes valid mono 16-bit 44100 Hz PCM WAV', () => {
    const buf = encodeWavBuffer(sine(440, 0.1, 0.5), 44100);
    const view = new DataView(buf);
    const str = (off: number, len: number) =>
      String.fromCharCode(...new Uint8Array(buf, off, len));

    expect(str(0, 4)).toBe('RIFF');
    expect(str(8, 4)).toBe('WAVE');
    expect(str(12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16);
    expect(str(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(4410 * 2);
  });

  it('handles tiny and invalid sample rates without looping or crashing', () => {
    const samples = new Float32Array([0.1, -0.2, 0.3, -0.4, 0.2, -0.1]);

    // Previously sampleRate < 5 made Math.round(sampleRate * 0.1) === 0 (infinite loop)
    for (const tinyRate of [1, 2, 4]) {
      const lufs = measureIntegratedLufs(samples, tinyRate);
      expect(typeof lufs).toBe('number');
    }

    expect(measureIntegratedLufs(samples, 0)).toBe(-Infinity);
    expect(measureIntegratedLufs(samples, -44100)).toBe(-Infinity);
    expect(measureIntegratedLufs(samples, Number.NaN)).toBe(-Infinity);
    expect(measureIntegratedLufs(samples, Number.POSITIVE_INFINITY)).toBe(-Infinity);

    expect(() => encodeWavBuffer(samples, 0)).toThrow(RangeError);
    expect(() => encodeWavBuffer(samples, -1)).toThrow(RangeError);
    expect(() => encodeWavBuffer(samples, Number.NaN)).toThrow(RangeError);
  });
});
