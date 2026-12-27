import { describe, it, expect, vi } from 'vitest';
import { VOICE_ACTIONS, type AudioClip, type VoiceAction, type VoicePack } from '@/types/voicepack';
import {
  CAT_ACCESSORIES,
  CAT_COATS,
  cycleCatAccessory,
  cycleCatCoat,
  generateCatTraits,
} from '@/lib/playground/catTraits';
import {
  PIANO_KEYS,
  PLAYGROUND_MELODIES,
  getMelodyDurationSec,
} from '@/lib/playground/melodies';
import { synthesizeDemoSamples } from '@/lib/playground/demoVoice';
import {
  computeEffectivePitch,
  computeRmsMouthLevel,
  semitonesToPlaybackRate,
  type PlaygroundAudioEngine,
} from '@/lib/playground/playgroundAudio';
import { createBuilderVoiceSource } from '@/lib/playground/voiceSources';

function makeClip(id: string, action: VoiceAction): AudioClip {
  return {
    id,
    action,
    blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }),
    url: `blob:mock-${id}`,
    duration: 0.5,
    fileName: `${action.toLowerCase()}.wav`,
    isValid: true,
    validationErrors: [],
    validationWarnings: [],
  };
}

function emptyClips(): Record<VoiceAction, AudioClip[]> {
  return {
    Normal: [],
    Hit: [],
    Angry: [],
    Happy: [],
    Death: [],
    Sad: [],
    Hiss: [],
    Purr: [],
    Sing: [],
  };
}

describe('Cat Playground traits', () => {
  it('generates deterministic traits from a string seed', () => {
    const a = generateCatTraits('pack_awesome_cat');
    const b = generateCatTraits('pack_awesome_cat');
    expect(a).toEqual(b);
    expect(a.chonk).toBeGreaterThanOrEqual(0.94);
    expect(a.chonk).toBeLessThanOrEqual(1.08);
  });

  it('cycles through all coats and accessories cleanly', () => {
    let traits = generateCatTraits(42);
    const seenCoats = new Set<string>();
    for (let i = 0; i < CAT_COATS.length; i++) {
      seenCoats.add(traits.coat.id);
      traits = cycleCatCoat(traits);
    }
    expect(seenCoats.size).toBe(CAT_COATS.length);

    const seenAcc = new Set<string>();
    for (let i = 0; i < CAT_ACCESSORIES.length; i++) {
      seenAcc.add(traits.accessory);
      traits = cycleCatAccessory(traits);
    }
    expect(seenAcc.size).toBe(CAT_ACCESSORIES.length);
  });
});

describe('Cat Playground audio math & melodies', () => {
  it('converts semitones to playback rates accurately and clamps extremes', () => {
    expect(semitonesToPlaybackRate(0)).toBeCloseTo(1, 5);
    expect(semitonesToPlaybackRate(12)).toBeCloseTo(2, 5);
    expect(semitonesToPlaybackRate(-12)).toBeCloseTo(0.5, 5);
    expect(semitonesToPlaybackRate(40)).toBeCloseTo(4, 5);
    expect(semitonesToPlaybackRate(-40)).toBeCloseTo(0.25, 5);
  });

  it('computes randomized and clamped effective pitch', () => {
    expect(computeEffectivePitch(3, false)).toBe(3);
    expect(computeEffectivePitch(0, true, () => 0)).toBe(-5);
    expect(computeEffectivePitch(0, true, () => 1)).toBe(5);
    expect(computeEffectivePitch(11, true, () => 1)).toBe(12);
    expect(computeEffectivePitch(-11, true, () => 0)).toBe(-12);
  });

  it('maps AnalyserNode silence to 0 and loud waves to bounded mouth open', () => {
    const silent = new Uint8Array(64).fill(128);
    expect(computeRmsMouthLevel(silent)).toBe(0);

    const loud = new Uint8Array(64).map((_, i) => (i % 2 === 0 ? 220 : 36));
    const level = computeRmsMouthLevel(loud);
    expect(level).toBeGreaterThan(0.7);
    expect(level).toBeLessThanOrEqual(1);
  });

  it('provides valid melodies and 1-octave piano keys', () => {
    expect(PLAYGROUND_MELODIES.length).toBeGreaterThanOrEqual(4);
    for (const melody of PLAYGROUND_MELODIES) {
      expect(melody.bpm).toBeGreaterThan(60);
      expect(getMelodyDurationSec(melody)).toBeGreaterThan(2);
    }
    expect(PIANO_KEYS).toHaveLength(8);
    expect(PIANO_KEYS[0].semitone).toBe(0);
    expect(PIANO_KEYS[7].semitone).toBe(12);
  });

  it('synthesizes bounded non-silent Demo Cat audio for all 9 actions', () => {
    for (const action of VOICE_ACTIONS) {
      const samples = synthesizeDemoSamples(action, 8000);
      expect(samples.length).toBeGreaterThan(500);
      let peak = 0;
      for (let i = 0; i < samples.length; i++) {
        const abs = Math.abs(samples[i]);
        if (abs > peak) peak = abs;
      }
      expect(peak).toBeGreaterThan(0.05);
      expect(peak).toBeLessThanOrEqual(0.95);
    }
  });
});

describe('Cat Playground builder voice source', () => {
  it('cycles action variants and falls back to first Normal clip for Sing', async () => {
    const clips = emptyClips();
    clips.Normal = [makeClip('n1', 'Normal'), makeClip('n2', 'Normal')];

    const pack: VoicePack = {
      name: 'Biscuit',
      author: 'Tester',
      gender: 'male',
      description: '',
      clips,
    };

    const source = createBuilderVoiceSource(pack);
    const fakeBuffer = { duration: 0.5 } as AudioBuffer;
    const decodeBlob = vi.fn().mockResolvedValue(fakeBuffer);
    const fakeEngine = { decodeBlob } as unknown as PlaygroundAudioEngine;

    const firstNormal = await source.loadActionBuffer('Normal', fakeEngine);
    const secondNormal = await source.loadActionBuffer('Normal', fakeEngine);
    expect(firstNormal?.clipLabel).toBe('Normal #1');
    expect(secondNormal?.clipLabel).toBe('Normal #2');

    // Sing falls back to first Normal clip
    const singFallback = await source.loadActionBuffer('Sing', fakeEngine);
    expect(singFallback?.usedFallback).toBe('Normal');
    expect(singFallback?.clipLabel).toBe('Normal #1');
    expect(decodeBlob).toHaveBeenLastCalledWith('builder:n1:4', clips.Normal[0].blob);

    // Empty non-Sing action returns null
    const emptyHit = await source.loadActionBuffer('Hit', fakeEngine);
    expect(emptyHit).toBeNull();
  });
});
