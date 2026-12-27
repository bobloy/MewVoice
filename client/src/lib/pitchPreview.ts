/**
 * Pitch-shifted audio preview using Web Audio API.
 * Mewgenics applies a ±0.5 pitch range to voice clips in-game.
 * playbackRate of 1.0 = normal, 0.5 = half speed/pitch, 1.5 = 1.5x speed/pitch.
 * The game's "pitch" maps to semitone offsets, but for a quick preview
 * we randomize playbackRate between ~0.7 and ~1.4 (approx ±5 semitones).
 */

import { AUDIO_REQUIREMENTS } from '@/types/voicepack';

let audioContext: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!audioContext) {
    audioContext = new AudioContext();
  }
  return audioContext;
}

const decodedCache = new WeakMap<Blob, AudioBuffer>();

export function computeRandomPlaybackRate(maxSemitones = 5, rand: () => number = Math.random): number {
  const clamped = Math.max(0, maxSemitones);
  const semitones = (rand() * 2 - 1) * clamped;
  return Math.pow(2, semitones / 12);
}

export async function playWithRandomPitch(
  blob: Blob,
  options: { maxSemitones?: number } = {},
): Promise<void> {
  if (blob.size > AUDIO_REQUIREMENTS.maxDecodeBytes) {
    throw new Error('Audio file is too large to preview (max 10 MB).');
  }

  const ctx = getAudioContext();
  if (ctx.state === 'suspended') await ctx.resume();

  let audioBuffer = decodedCache.get(blob);

  if (!audioBuffer) {
    const arrayBuffer = await blob.arrayBuffer();
    audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    decodedCache.set(blob, audioBuffer);
  }

  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.playbackRate.value = computeRandomPlaybackRate(options.maxSemitones ?? 5);

  source.connect(ctx.destination);
  source.start();
}
