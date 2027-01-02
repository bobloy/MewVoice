import { describe, it, expect } from 'vitest';
import {
  TauriCommandError,
  loadState,
  detectModPaths,
  isGameRunning,
  readVoicePatch,
  restoreVanillaVoices,
  diagnosePackAudio,
  writeEmoteManifest,
  onPackDownloadProgress,
  getCommunityPreviewUrl,
  installPublishedPack,
} from '@/lib/commands';

describe('commands', () => {
  it('TauriCommandError captures command name, message, and cause', () => {
    const cause = new Error('boom');
    const err = new TauriCommandError('install_pack', 'failed', cause);
    expect(err.name).toBe('TauriCommandError');
    expect(err.command).toBe('install_pack');
    expect(err.message).toBe('failed');
    expect(err.cause).toBe(cause);
  });

  it('provides safe browser-mode fallbacks when Tauri runtime is absent', async () => {
    const state = await loadState();
    expect(state.packs).toEqual([]);
    expect(await detectModPaths()).toEqual([]);
    expect(await isGameRunning()).toBe(false);
    expect(await readVoicePatch('C:\\mods')).toBeNull();
    expect(await restoreVanillaVoices('C:\\mods')).toBe('already_clean');
    expect((await diagnosePackAudio('C:\\mods', 'cat_a')).warnings).toEqual([]);
    expect(await writeEmoteManifest('C:\\mods', true, [])).toBe('written');
    expect(await writeEmoteManifest('C:\\mods', false, [])).toBe('disabled');
    const unlisten = await onPackDownloadProgress(() => {});
    expect(typeof unlisten).toBe('function');
    unlisten();
  });

  it('validates packId in getCommunityPreviewUrl and installPublishedPack', async () => {
    expect(getCommunityPreviewUrl('pack_123-abc')).toBe('/api/voicepacks/pack_123-abc/preview');
    expect(getCommunityPreviewUrl('pack_123-abc', 'Normal', 2)).toBe(
      '/api/voicepacks/pack_123-abc/preview?action=Normal&index=2',
    );
    expect(getCommunityPreviewUrl('pack_123-abc', 'Hit')).toBe(
      '/api/voicepacks/pack_123-abc/preview?action=Hit',
    );

    for (const badId of ['', '../evil', 'pack/sub', 'pack?foo=bar', 'pack#frag', 'a'.repeat(129)]) {
      expect(() => getCommunityPreviewUrl(badId)).toThrow(/Invalid pack ID/i);
      await expect(installPublishedPack(badId, 'C:\\mods')).rejects.toThrow(/Invalid pack ID/i);
    }
  });
});
