/**
 * Voice sources for the Desktop Cat Playground:
 *  - Installed local voice packs (via hardened Tauri IPC commands)
 *  - Community Library voice packs (via Rust reqwest fetch_remote_preview_clip)
 *  - Built-in offline Demo Cat synthesizer
 */

import type { InstalledVoicePack } from '@/types/manager';
import type { CommunityPackMeta } from '@/types/library';
import * as cmd from '@/lib/commands';
import { VOICE_ACTIONS, type VoiceAction } from './actions';
import { createDemoActionBuffer } from './demoVoice';
import type { PlaygroundAudioEngine } from './playgroundAudio';

export interface LoadedActionClip {
  buffer: AudioBuffer;
  usedFallback?: VoiceAction;
  clipLabel?: string;
}

export interface PlaygroundVoiceSource {
  id: string;
  name: string;
  subtitle?: string;
  isDemo?: boolean;
  clipCounts: Partial<Record<VoiceAction, number>>;
  loadActionBuffer: (
    action: VoiceAction,
    engine: PlaygroundAudioEngine,
  ) => Promise<LoadedActionClip | null>;
}

export function base64ToArrayBuffer(dataBase64: string): ArrayBuffer {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function createDemoVoiceSource(): PlaygroundVoiceSource {
  const clipCounts: Partial<Record<VoiceAction, number>> = {};
  for (const action of VOICE_ACTIONS) {
    clipCounts[action] = 1;
  }

  return {
    id: 'demo-cat',
    name: 'Demo Cat (Built-in Synth)',
    subtitle: 'Try actions and singing right away — no installed pack needed',
    isDemo: true,
    clipCounts,
    async loadActionBuffer(action, engine) {
      const cacheKey = `demo:${action}`;
      const cached = engine.getCachedBuffer(cacheKey);
      if (cached) {
        return { buffer: cached, clipLabel: `Demo ${action}` };
      }
      const ctx = await engine.resume();
      const buffer = createDemoActionBuffer(ctx, action);
      engine.setCachedBuffer(cacheKey, buffer);
      return { buffer, clipLabel: `Demo ${action}` };
    },
  };
}

export function createInstalledPackVoiceSource(
  modRoot: string,
  pack: InstalledVoicePack,
): PlaygroundVoiceSource {
  const clipCounts: Partial<Record<VoiceAction, number>> = {};
  for (const action of VOICE_ACTIONS) {
    clipCounts[action] = pack.clipCounts?.[action] ?? 0;
  }

  let clipMapPromise: Promise<Record<string, string[]>> | null = null;
  const variantCursor = new Map<VoiceAction, number>();

  const getClipMap = () => {
    if (!clipMapPromise) {
      clipMapPromise = cmd.listPackClips(modRoot, pack.folderName);
    }
    return clipMapPromise;
  };

  return {
    id: `installed:${pack.id}`,
    name: pack.name,
    subtitle: pack.author ? `Installed · by ${pack.author}` : `Installed (${pack.folderName})`,
    clipCounts,
    async loadActionBuffer(action, engine) {
      const clipMap = await getClipMap();

      let targetAction: VoiceAction = action;
      let files = clipMap[action] ?? [];
      let usedFallback: VoiceAction | undefined;

      if (files.length === 0 && action === 'Sing' && (clipMap.Normal?.length ?? 0) > 0) {
        targetAction = 'Normal';
        files = clipMap.Normal;
        usedFallback = 'Normal';
      }

      if (files.length === 0) return null;

      // Mewgenics uses the first Normal clip for Sing fallback; cycle variants otherwise
      const idx =
        usedFallback === 'Normal'
          ? 0
          : (variantCursor.get(targetAction) ?? 0) % files.length;
      if (usedFallback !== 'Normal') {
        variantCursor.set(targetAction, idx + 1);
      }

      const fileName = files[idx];
      const cacheKey = `installed:${pack.folderName}:${fileName}`;
      const cached = engine.getCachedBuffer(cacheKey);
      if (cached) {
        return { buffer: cached, usedFallback, clipLabel: fileName };
      }

      const payload = await cmd.readPackClip(modRoot, pack.folderName, fileName);
      const arrayBuffer = base64ToArrayBuffer(payload.dataBase64);
      const buffer = await engine.decodeArrayBuffer(cacheKey, arrayBuffer);
      return { buffer, usedFallback, clipLabel: payload.fileName };
    },
  };
}

export function createRemoteCommunityVoiceSource(
  pack: CommunityPackMeta,
): PlaygroundVoiceSource {
  const clipCounts: Partial<Record<VoiceAction, number>> = {};
  for (const action of VOICE_ACTIONS) {
    const count = pack.clipCounts?.[action];
    clipCounts[action] = typeof count === 'number' && Number.isFinite(count) ? count : 0;
  }

  return {
    id: `community:${pack.id}`,
    name: pack.name,
    subtitle: `Community Pack · by ${pack.steamName || pack.author || 'Anonymous'}`,
    clipCounts,
    async loadActionBuffer(action, engine) {
      let targetAction: VoiceAction = action;
      let usedFallback: VoiceAction | undefined;

      const count = clipCounts[action] ?? 0;
      if (count === 0) {
        if (action === 'Sing' && (clipCounts.Normal ?? 0) > 0) {
          targetAction = 'Normal';
          usedFallback = 'Normal';
        } else {
          return null;
        }
      }

      const cacheKey = `community:${pack.id}:${targetAction}`;
      const cached = engine.getCachedBuffer(cacheKey);
      if (cached) {
        return { buffer: cached, usedFallback, clipLabel: `${targetAction} preview` };
      }

      const payload = await cmd.fetchCommunityPreviewClip(pack.id, targetAction);
      const arrayBuffer = base64ToArrayBuffer(payload.dataBase64);
      const buffer = await engine.decodeArrayBuffer(cacheKey, arrayBuffer);
      return { buffer, usedFallback, clipLabel: `${targetAction} preview` };
    },
  };
}
