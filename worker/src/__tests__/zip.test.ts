import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import {
  buildVoicePackZip,
  listWavFiles,
  extractFile,
  MEWVOICE_TOOL_VERSION,
  MAX_PACK_ZIP_BYTES,
} from '../lib/zip';

function sampleWavBytes(): ArrayBuffer {
  return new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer;
}

describe('zip helpers', () => {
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
  });
});
