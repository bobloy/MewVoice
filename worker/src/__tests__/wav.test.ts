import { describe, it, expect } from 'vitest';
import { validateWav } from '../lib/wav';

interface WavOptions {
  riff?: string;
  wave?: string;
  fmt?: string;
  fmtSize?: number;
  audioFormat?: number;
  channels?: number;
  sampleRate?: number;
  byteRate?: number;
  blockAlign?: number;
  bitsPerSample?: number;
  dataSize?: number;
  declaredDataSize?: number;
  extraChunk?: { id: string; size: number };
  trailingBytes?: number;
  omitData?: boolean;
}

function makeWav(opts: WavOptions = {}): ArrayBuffer {
  const {
    riff = 'RIFF',
    wave = 'WAVE',
    fmt = 'fmt ',
    fmtSize = 16,
    audioFormat = 1,
    channels = 1,
    sampleRate = 44100,
    bitsPerSample = 16,
    byteRate = sampleRate * channels * (bitsPerSample / 8),
    blockAlign = channels * (bitsPerSample / 8),
    dataSize = 8820, // 0.1s mono 16-bit 44100 Hz
    declaredDataSize = dataSize,
    extraChunk,
    trailingBytes = 0,
    omitData = false,
  } = opts;

  const fmtPaddedLen = fmtSize + (fmtSize & 1);
  const extraLen = extraChunk ? 8 + extraChunk.size + (extraChunk.size & 1) : 0;
  const dataLen = omitData ? 0 : 8 + dataSize;
  const buf = new ArrayBuffer(20 + fmtPaddedLen + extraLen + dataLen + trailingBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, riff);
  view.setUint32(4, buf.byteLength - 8, true);
  writeStr(8, wave);
  writeStr(12, fmt);
  view.setUint32(16, fmtSize, true);
  if (fmtSize >= 16) {
    view.setUint16(20, audioFormat, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
  }

  let off = 20 + fmtPaddedLen;
  if (extraChunk) {
    writeStr(off, extraChunk.id);
    view.setUint32(off + 4, extraChunk.size, true);
    off += 8 + extraChunk.size + (extraChunk.size & 1);
  }
  if (!omitData) {
    writeStr(off, 'data');
    view.setUint32(off + 4, declaredDataSize, true);
  }
  return buf;
}

describe('validateWav', () => {
  it('accepts valid mono 16-bit 44100 Hz PCM WAV', () => {
    const info = validateWav(makeWav());
    expect(info.sampleRate).toBe(44100);
    expect(info.channels).toBe(1);
    expect(info.bitsPerSample).toBe(16);
    expect(info.duration).toBeCloseTo(0.1, 4);
  });

  it('skips extra metadata chunks before data', () => {
    const info = validateWav(makeWav({ extraChunk: { id: 'LIST', size: 24 } }));
    expect(info.dataSize).toBe(8820);
  });

  it('rejects too-small buffers and bad headers', () => {
    expect(() => validateWav(new ArrayBuffer(12))).toThrow(/too small/i);
    expect(() => validateWav(makeWav({ riff: 'XXXX' }))).toThrow(/RIFF/);
    expect(() => validateWav(makeWav({ wave: 'XXXX' }))).toThrow(/WAVE/);
    expect(() => validateWav(makeWav({ fmt: 'XXXX' }))).toThrow(/fmt/);
    expect(() => validateWav(makeWav({ omitData: true, extraChunk: { id: 'LIST', size: 16 } }))).toThrow(/data chunk/i);
  });

  it('rejects non-PCM encodings', () => {
    expect(() => validateWav(makeWav({ audioFormat: 3 }))).toThrow(/IEEE Float/);
    expect(() => validateWav(makeWav({ audioFormat: 6 }))).toThrow(/A-law/);
    expect(() => validateWav(makeWav({ audioFormat: 7 }))).toThrow(/μ-law/);
    expect(() => validateWav(makeWav({ audioFormat: 2 }))).toThrow(/expected PCM=1/);
  });

  it('rejects wrong channels, sample rate, and bit depth', () => {
    expect(() => validateWav(makeWav({ channels: 2 }))).toThrow(/mono/i);
    expect(() => validateWav(makeWav({ sampleRate: 48000 }))).toThrow(/44100 Hz/);
    expect(() => validateWav(makeWav({ bitsPerSample: 8 }))).toThrow(/16-bit/);
  });

  it('rejects clips shorter than 0.05s or longer than 10s', () => {
    expect(() => validateWav(makeWav({ dataSize: 1000 }))).toThrow(/too short/i);
    expect(() => validateWav(makeWav({ dataSize: 44100 * 2 * 11 }))).toThrow(/too long/i);
  });

  it('supports extended fmt chunk (>16 bytes) and odd-sized RIFF chunks', () => {
    const infoExt = validateWav(makeWav({ fmtSize: 18 }));
    expect(infoExt.dataSize).toBe(8820);

    const infoOdd = validateWav(makeWav({ extraChunk: { id: 'LIST', size: 5 } }));
    expect(infoOdd.dataSize).toBe(8820);
  });

  it('rejects invalid fmtSize, wrong byteRate/blockAlign, and truncated data chunks', () => {
    const badFmt = makeWav();
    new DataView(badFmt).setUint32(16, 12, true);
    expect(() => validateWav(badFmt)).toThrow(/fmt chunk size/i);

    const hugeFmt = makeWav();
    new DataView(hugeFmt).setUint32(16, 999999, true);
    expect(() => validateWav(hugeFmt)).toThrow(/fmt chunk size/i);

    expect(() => validateWav(makeWav({ byteRate: 44100 }))).toThrow(/byte rate/i);
    expect(() => validateWav(makeWav({ blockAlign: 4 }))).toThrow(/block align/i);
    expect(() => validateWav(makeWav({ dataSize: 8820, declaredDataSize: 20000 }))).toThrow(/past end of file/i);
  });

  it('rejects bloated trailing payload and files exceeding 1 MB', () => {
    // Small trailing metadata (<= 64 KiB) is tolerated
    expect(validateWav(makeWav({ trailingBytes: 128 })).dataSize).toBe(8820);

    // Excessive trailing data (> 64 KiB) is rejected
    expect(() => validateWav(makeWav({ trailingBytes: 65537 }))).toThrow(/trailing data/i);

    // Total file > 1 MiB is rejected
    expect(() => validateWav(new ArrayBuffer(1024 * 1024 + 1))).toThrow(/too large/i);
  });
});
