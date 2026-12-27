/**
 * Voice sources that connect the Cat Playground to:
 *  - Live Pack Builder clips (in-memory AudioClip Blobs)
 *  - Published Community Library packs (/api/voicepacks/:id/preview?action=...)
 *  - Offline synthesized Demo Cat (zero network, works immediately)
 */

import {
  VOICE_ACTIONS,
  type AudioClip,
  type VoiceAction,
  type VoicePack,
  type VoicePackMeta,
} from '@/types/voicepack';
import { getPreviewUrl } from '@/lib/api';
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

export function createDemoVoiceSource(): PlaygroundVoiceSource {
  const clipCounts: Partial<Record<VoiceAction, number>> = {};
  for (const action of VOICE_ACTIONS) {
    clipCounts[action] = 1;
  }

  return {
    id: 'demo-cat',
    name: 'Demo Cat (Built-in Synth)',
    subtitle: 'Try actions and singing right away — no pack needed',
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

export function createBuilderVoiceSource(
  pack: VoicePack,
  stableId = 'builder-live',
): PlaygroundVoiceSource {
  const clipCounts: Partial<Record<VoiceAction, number>> = {};
  for (const action of VOICE_ACTIONS) {
    clipCounts[action] = pack.clips[action]?.length ?? 0;
  }

  // Round-robin variant index per action so repeated clicks audition every clip
  const variantCursor = new Map<VoiceAction, number>();

  const pickClip = (clips: AudioClip[], action: VoiceAction): { clip: AudioClip; idx: number } => {
    const idx = (variantCursor.get(action) ?? 0) % clips.length;
    variantCursor.set(action, idx + 1);
    return { clip: clips[idx], idx };
  };

  return {
    id: stableId,
    name: pack.name.trim() || 'Untitled Draft Pack',
    subtitle: 'Live Pack Builder clips',
    clipCounts,
    async loadActionBuffer(action, engine) {
      let targetAction: VoiceAction = action;
      let clips = pack.clips[action] ?? [];
      let usedFallback: VoiceAction | undefined;

      if (clips.length === 0 && action === 'Sing' && (pack.clips.Normal?.length ?? 0) > 0) {
        targetAction = 'Normal';
        clips = pack.clips.Normal;
        usedFallback = 'Normal';
      }

      if (clips.length === 0) return null;

      // For Sing fallback, Mewgenics always uses the first Normal clip
      const { clip, idx } =
        usedFallback === 'Normal'
          ? { clip: clips[0], idx: 0 }
          : pickClip(clips, targetAction);

      const cacheKey = `builder:${clip.id}:${clip.blob.size}`;
      const buffer = await engine.decodeBlob(cacheKey, clip.blob);
      return {
        buffer,
        usedFallback,
        clipLabel: `${targetAction} #${idx + 1}`,
      };
    },
  };
}

export function createCommunityVoiceSource(pack: VoicePackMeta): PlaygroundVoiceSource {
  return {
    id: `community:${pack.id}`,
    name: pack.name,
    subtitle: `by ${pack.steamName || pack.author || 'Anonymous'}`,
    clipCounts: pack.clipCounts,
    async loadActionBuffer(action, engine) {
      let targetAction: VoiceAction = action;
      let usedFallback: VoiceAction | undefined;

      const count = pack.clipCounts[action] ?? 0;
      if (count === 0) {
        if (action === 'Sing' && (pack.clipCounts.Normal ?? 0) > 0) {
          targetAction = 'Normal';
          usedFallback = 'Normal';
        } else {
          return null;
        }
      }

      const cacheKey = `community:${pack.id}:${targetAction}`;
      const cached = engine.getCachedBuffer(cacheKey);
      if (cached) {
        return {
          buffer: cached,
          usedFallback,
          clipLabel: `${targetAction} preview`,
        };
      }

      const response = await fetch(getPreviewUrl(pack.id, targetAction), {
        credentials: 'same-origin',
      });
      if (!response.ok) {
        throw new Error(`Could not load ${targetAction} clip (HTTP ${response.status})`);
      }

      const data = await response.arrayBuffer();
      const buffer = await engine.decodeArrayBuffer(cacheKey, data);
      return {
        buffer,
        usedFallback,
        clipLabel: `${targetAction} preview`,
      };
    },
  };
}
