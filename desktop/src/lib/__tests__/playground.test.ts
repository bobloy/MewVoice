import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  base64ToArrayBuffer,
  createInstalledPackVoiceSource,
  createRemoteCommunityVoiceSource,
} from '@/lib/playground/desktopVoiceSources';
import {
  computeEffectivePitch,
  semitonesToPlaybackRate,
  type PlaygroundAudioEngine,
} from '@/lib/playground/playgroundAudio';
import type { InstalledVoicePack } from '@/types/manager';
import type { CommunityPackMeta } from '@/types/library';
import * as cmd from '@/lib/commands';

vi.mock('@/lib/commands', () => ({
  listPackClips: vi.fn(),
  readPackClip: vi.fn(),
  fetchCommunityPreviewClip: vi.fn(),
}));

describe('Desktop Playground voice sources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('decodes base64 audio payloads cleanly into an ArrayBuffer', () => {
    const ab = base64ToArrayBuffer(btoa('RIFF'));
    const bytes = new Uint8Array(ab);
    expect(Array.from(bytes)).toEqual([82, 73, 70, 70]);
  });

  it('loads installed pack clips lazily and falls back to Normal[0] for Sing', async () => {
    vi.mocked(cmd.listPackClips).mockResolvedValue({
      Normal: ['normal1.wav', 'normal2.wav'],
      Hit: ['hit1.wav'],
      Sing: [],
    });
    vi.mocked(cmd.readPackClip).mockImplementation(async (_root, _folder, fileName) => ({
      fileName,
      mimeType: 'audio/wav',
      dataBase64: btoa('RIFFtest'),
    }));

    const pack: InstalledVoicePack = {
      id: 'my_cat',
      name: 'My Cat',
      folderName: 'my_cat',
      gonFileName: 'my_cat.gon',
      author: 'Tester',
      gender: 'male',
      description: '',
      isEnabled: true,
      frequency: 1,
      isBasePack: false,
      installedAt: '',
      clipCounts: { Normal: 2, Hit: 1 },
    };

    const fakeBuffer = { duration: 0.4 } as AudioBuffer;
    const engine = {
      getCachedBuffer: vi.fn().mockReturnValue(undefined),
      decodeArrayBuffer: vi.fn().mockResolvedValue(fakeBuffer),
    } as unknown as PlaygroundAudioEngine;

    const source = createInstalledPackVoiceSource('C:/Mods', pack);

    const n1 = await source.loadActionBuffer('Normal', engine);
    const n2 = await source.loadActionBuffer('Normal', engine);
    expect(n1?.clipLabel).toBe('normal1.wav');
    expect(n2?.clipLabel).toBe('normal2.wav');
    expect(cmd.listPackClips).toHaveBeenCalledTimes(1);

    const sing = await source.loadActionBuffer('Sing', engine);
    expect(sing?.usedFallback).toBe('Normal');
    expect(sing?.clipLabel).toBe('normal1.wav');
  });

  it('loads community pack preview clips via Rust IPC with Sing fallback', async () => {
    vi.mocked(cmd.fetchCommunityPreviewClip).mockResolvedValue({
      mimeType: 'audio/wav',
      dataBase64: btoa('RIFFcomm'),
    });

    const pack: CommunityPackMeta = {
      id: 'comm_cat',
      name: 'Community Cat',
      author: 'Someone',
      gender: 'female',
      description: '',
      clipCounts: { Normal: 3, Hit: 2, Sing: 0 },
      createdAt: '2026-12-27T00:00:00Z',
      downloads: 12,
      score: 4,
    };

    const fakeBuffer = { duration: 0.4 } as AudioBuffer;
    const engine = {
      getCachedBuffer: vi.fn().mockReturnValue(undefined),
      decodeArrayBuffer: vi.fn().mockResolvedValue(fakeBuffer),
    } as unknown as PlaygroundAudioEngine;

    const source = createRemoteCommunityVoiceSource(pack);
    const sing = await source.loadActionBuffer('Sing', engine);
    expect(sing?.usedFallback).toBe('Normal');
    expect(cmd.fetchCommunityPreviewClip).toHaveBeenCalledWith('comm_cat', 'Normal');

    // Action with 0 clips returns null without calling backend
    const purr = await source.loadActionBuffer('Purr', engine);
    expect(purr).toBeNull();
  });

  it('matches Mewgenics semitone pitch math', () => {
    expect(semitonesToPlaybackRate(0)).toBeCloseTo(1, 5);
    expect(semitonesToPlaybackRate(12)).toBeCloseTo(2, 5);
    expect(computeEffectivePitch(-2, false)).toBe(-2);
  });
});
