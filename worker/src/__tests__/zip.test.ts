import { describe, it, expect, vi, afterEach } from 'vitest';
import JSZip from 'jszip';
import {
  buildVoicePackZip,
  listWavFiles,
  extractFile,
  extractRandomPreviewWav,
  MEWVOICE_TOOL_VERSION,
  MAX_PACK_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_PREVIEW_WAV_BYTES,
} from '../lib/zip';

function sampleWavBytes(): ArrayBuffer {
  return new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer;
}

describe('zip helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a pack zip with metadata, modinfo.gon, .gon, and WAV files', async () => {
    const zipBuf = await buildVoicePackZip(
      'custom_test_abc12345',
      {
        name: 'Test Cat',
        author: 'Tester',
        gender: 'female',
        description: 'Meow',
        pack_name: 'custom_test_abc12345',
        build_id: 'abc12345',
        clip_counts: { Normal: 1, Hit: 1 },
        created_at: '2026-12-21T00:00:00.000Z',
        tool_version: MEWVOICE_TOOL_VERSION,
      },
      [
        { action: 'Normal', index: 1, data: sampleWavBytes() },
        { action: 'Hit', index: 1, data: sampleWavBytes() },
      ],
    );

    const zip = await JSZip.loadAsync(zipBuf);
    expect(zip.file('description.json')).toBeTruthy();
    expect(await zip.file('modinfo.gon')?.async('string')).toBe('requires_version [1.0 1.1 1.2]\n');

    const meta = JSON.parse(await zip.file('metadata_custom_test_abc12345.json')!.async('string'));
    expect(meta.tool_version).toBe(MEWVOICE_TOOL_VERSION);

    const gon = await zip.file('audio/voices/custom_test_abc12345.gon')!.async('string');
    expect(gon).toContain('distinctly_female true');

    const allWavs = await listWavFiles(zipBuf);
    expect(allWavs.sort()).toEqual([
      'audio/voices/custom_test_abc12345/hit1.wav',
      'audio/voices/custom_test_abc12345/normal1.wav',
    ]);

    const onlyHit = await listWavFiles(zipBuf, 'Hit');
    expect(onlyHit).toEqual(['audio/voices/custom_test_abc12345/hit1.wav']);

    const extracted = await extractFile(zipBuf, onlyHit[0]);
    expect(new Uint8Array(extracted)).toEqual(new Uint8Array(sampleWavBytes()));
  });

  it('throws when extracting a missing file', async () => {
    const zipBuf = await buildVoicePackZip(
      'custom_t_1',
      {
        name: 'T',
        author: '',
        gender: 'male',
        description: '',
        pack_name: 'custom_t_1',
        build_id: '1',
        clip_counts: { Normal: 1 },
        created_at: '2026-12-21T00:00:00.000Z',
        tool_version: MEWVOICE_TOOL_VERSION,
      },
      [{ action: 'Normal', index: 1, data: sampleWavBytes() }],
    );
    await expect(extractFile(zipBuf, 'missing.wav')).rejects.toThrow(/not found/i);
  });

  it('rejects buffers exceeding MAX_PACK_ZIP_BYTES', async () => {
    const oversized = { byteLength: MAX_PACK_ZIP_BYTES + 1 } as ArrayBuffer;
    await expect(listWavFiles(oversized)).rejects.toThrow(/maximum allowed size/i);
    await expect(extractFile(oversized, 'x.wav')).rejects.toThrow(/maximum allowed size/i);
    await expect(extractRandomPreviewWav(oversized)).rejects.toThrow(/maximum allowed size/i);
  });

  it('extractRandomPreviewWav parses JSZip.loadAsync once and filters by action', async () => {
    const zipBuf = await buildVoicePackZip(
      'custom_prev_1',
      {
        name: 'Prev',
        author: 'A',
        gender: 'male',
        description: '',
        pack_name: 'custom_prev_1',
        build_id: '1',
        clip_counts: { Normal: 1, Hit: 1 },
        created_at: '2026-12-21T00:00:00.000Z',
        tool_version: MEWVOICE_TOOL_VERSION,
      },
      [
        { action: 'Normal', index: 1, data: new Uint8Array([1, 2, 3, 4]).buffer },
        { action: 'Hit', index: 1, data: new Uint8Array([9, 8, 7, 6]).buffer },
      ],
    );

    const loadSpy = vi.spyOn(JSZip, 'loadAsync');
    const hitBytes = await extractRandomPreviewWav(zipBuf, 'Hit');
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(hitBytes!)).toEqual(new Uint8Array([9, 8, 7, 6]));

    expect(await extractRandomPreviewWav(zipBuf, 'Sing')).toBeNull();
  });

  it('extractRandomPreviewWav extracts clips deterministically in natural order when clipIndex is provided', async () => {
    const wavs = Array.from({ length: 10 }, (_, idx) => ({
      action: 'Normal',
      index: idx + 1,
      data: new Uint8Array([idx + 1, 10, 20, 30]).buffer,
    }));
    const zipBuf = await buildVoicePackZip(
      'custom_prev_indexed',
      {
        name: 'Indexed',
        author: 'A',
        gender: 'male',
        description: '',
        pack_name: 'custom_prev_indexed',
        build_id: '2',
        clip_counts: { Normal: 10 },
        created_at: '2026-12-21T00:00:00.000Z',
        tool_version: MEWVOICE_TOOL_VERSION,
      },
      wavs,
    );

    const first = await extractRandomPreviewWav(zipBuf, 'Normal', 0);
    const second = await extractRandomPreviewWav(zipBuf, 'Normal', 1);
    const tenth = await extractRandomPreviewWav(zipBuf, 'Normal', 9);
    expect(new Uint8Array(first!)).toEqual(new Uint8Array([1, 10, 20, 30]));
    expect(new Uint8Array(second!)).toEqual(new Uint8Array([2, 10, 20, 30]));
    expect(new Uint8Array(tenth!)).toEqual(new Uint8Array([10, 10, 20, 30]));

    expect(await extractRandomPreviewWav(zipBuf, 'Normal', 10)).toBeNull();
    expect(await extractRandomPreviewWav(zipBuf, 'Normal', -1)).toBeNull();
    expect(await extractRandomPreviewWav(zipBuf, 'Normal', 1.5)).toBeNull();
  });

  it('rejects ZIP archives exceeding MAX_ZIP_ENTRIES or MAX_PREVIEW_WAV_BYTES', async () => {
    const manyEntriesZip = new JSZip();
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) {
      manyEntriesZip.file(`f${i}.wav`, new Uint8Array([1, 2]));
    }
    const manyBuf = await manyEntriesZip.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
    await expect(extractRandomPreviewWav(manyBuf)).rejects.toThrow(/entry count/i);

    // Highly compressible >2 MiB WAV (mini ZIP bomb)
    const bombZip = new JSZip();
    bombZip.file('audio/voices/bomb/normal1.wav', new Uint8Array(MAX_PREVIEW_WAV_BYTES + 1024));
    const bombBuf = await bombZip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    expect(bombBuf.byteLength).toBeLessThan(100_000);
    await expect(extractRandomPreviewWav(bombBuf)).rejects.toThrow(/uncompressed size/i);
  });
});
