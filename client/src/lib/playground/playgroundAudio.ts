/**
 * Web Audio playback, pitch-shifting, lip-sync RMS metering, and singing
 * sequencer for the Cat Playground.
 */

import { AUDIO_REQUIREMENTS } from '@/types/voicepack';
import type { PlaygroundMelody } from './melodies';

const MAX_CACHE_ENTRIES = 48;

export function semitonesToPlaybackRate(semitones: number): number {
  const clamped = Math.max(-24, Math.min(24, semitones));
  return Math.pow(2, clamped / 12);
}

export function computeEffectivePitch(
  baseSemitones: number,
  randomize: boolean,
  rand: () => number = Math.random,
): number {
  const offset = randomize ? (rand() * 2 - 1) * 5 : 0;
  const total = baseSemitones + offset;
  return Math.max(-12, Math.min(12, Math.round(total * 10) / 10));
}

/**
 * Convert unsigned 8-bit AnalyserNode time-domain samples (128 = silence)
 * into a smooth 0..1 mouth-open factor.
 */
export function computeRmsMouthLevel(timeDomainBytes: Uint8Array): number {
  if (timeDomainBytes.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < timeDomainBytes.length; i++) {
    const centered = (timeDomainBytes[i] - 128) / 128;
    sumSq += centered * centered;
  }
  const rms = Math.sqrt(sumSq / timeDomainBytes.length);
  // Amplify typical speech/meow RMS (~0.02..0.28) into a lively 0..1 curve
  if (rms < 0.012) return 0;
  return Math.min(1, Math.pow((rms - 0.012) / 0.22, 0.72));
}

interface ActiveSourceHandle {
  stop: () => void;
}

export class PlaygroundAudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserData: Uint8Array<ArrayBuffer> | null = null;
  private masterGain: GainNode | null = null;
  private voiceGain: GainNode | null = null;
  private backingGain: GainNode | null = null;

  private bufferCache = new Map<string, AudioBuffer>();
  private activeSources = new Set<ActiveSourceHandle>();
  private melodyTimers = new Set<ReturnType<typeof setTimeout>>();
  private melodyGeneration = 0;

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.9;
      this.masterGain.connect(this.ctx.destination);

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.5;
      this.analyserData = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));

      this.voiceGain = this.ctx.createGain();
      this.voiceGain.gain.value = 1.0;
      this.voiceGain.connect(this.analyser);
      this.analyser.connect(this.masterGain);

      this.backingGain = this.ctx.createGain();
      this.backingGain.gain.value = 0.16;
      this.backingGain.connect(this.masterGain);
    }
    return this.ctx;
  }

  async resume(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx;
  }

  getCachedBuffer(key: string): AudioBuffer | undefined {
    const existing = this.bufferCache.get(key);
    if (existing) {
      // Refresh LRU ordering
      this.bufferCache.delete(key);
      this.bufferCache.set(key, existing);
    }
    return existing;
  }

  setCachedBuffer(key: string, buffer: AudioBuffer): void {
    if (this.bufferCache.has(key)) {
      this.bufferCache.delete(key);
    } else if (this.bufferCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.bufferCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.bufferCache.delete(oldestKey);
      }
    }
    this.bufferCache.set(key, buffer);
  }

  async decodeBlob(cacheKey: string, blob: Blob): Promise<AudioBuffer> {
    const cached = this.getCachedBuffer(cacheKey);
    if (cached) return cached;
    if (blob.size > AUDIO_REQUIREMENTS.maxDecodeBytes) {
      throw new Error('Audio clip is too large to preview (max 10 MB).');
    }
    const ctx = await this.resume();
    const arrayBuffer = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    this.setCachedBuffer(cacheKey, decoded);
    return decoded;
  }

  async decodeArrayBuffer(cacheKey: string, data: ArrayBuffer): Promise<AudioBuffer> {
    const cached = this.getCachedBuffer(cacheKey);
    if (cached) return cached;
    if (data.byteLength > AUDIO_REQUIREMENTS.maxDecodeBytes) {
      throw new Error('Audio clip is too large to preview (max 10 MB).');
    }
    const ctx = await this.resume();
    const decoded = await ctx.decodeAudioData(data.slice(0));
    this.setCachedBuffer(cacheKey, decoded);
    return decoded;
  }

  /** Play a single clip through the lip-sync analyser at the given semitone offset. */
  async playBuffer(
    buffer: AudioBuffer,
    options: { semitones: number; maxDurationSec?: number; onEnded?: () => void },
  ): Promise<void> {
    const ctx = await this.resume();
    if (!this.voiceGain) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = semitonesToPlaybackRate(options.semitones);
    source.connect(this.voiceGain);

    const handle: ActiveSourceHandle = {
      stop: () => {
        try {
          source.onended = null;
          source.stop();
          source.disconnect();
        } catch {
          // Ignore already-stopped source
        }
      },
    };
    this.activeSources.add(handle);

    source.onended = () => {
      this.activeSources.delete(handle);
      try {
        source.disconnect();
      } catch {
        // Ignore
      }
      options.onEnded?.();
    };

    if (options.maxDurationSec !== undefined) {
      source.start(0, 0, Math.min(buffer.duration, options.maxDurationSec * source.playbackRate.value));
    } else {
      source.start(0);
    }
  }

  /** Soft marimba/triangle accompaniment note routed outside the voice analyser. */
  private playBackingTone(semitone: number, durationSec: number): void {
    if (!this.ctx || !this.backingGain) return;
    const now = this.ctx.currentTime;
    // Center around C4 (261.63 Hz)
    const freq = 261.63 * semitonesToPlaybackRate(semitone);

    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.8, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.08, durationSec * 0.95));

    osc.connect(env);
    env.connect(this.backingGain);

    const handle: ActiveSourceHandle = {
      stop: () => {
        try {
          osc.stop();
          osc.disconnect();
          env.disconnect();
        } catch {
          // Ignore
        }
      },
    };
    this.activeSources.add(handle);
    osc.onended = () => {
      this.activeSources.delete(handle);
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // Ignore
      }
    };

    osc.start(now);
    osc.stop(now + Math.max(0.09, durationSec));
  }

  /** Sing a single note (e.g. from the interactive mini piano). */
  async playSingNote(
    buffer: AudioBuffer,
    options: { baseSemitones: number; noteSemitone: number; backingTrack: boolean; onEnded?: () => void },
  ): Promise<void> {
    await this.resume();
    if (options.backingTrack) {
      this.playBackingTone(options.noteSemitone, 0.38);
    }
    await this.playBuffer(buffer, {
      semitones: options.baseSemitones + options.noteSemitone,
      maxDurationSec: 0.65,
      onEnded: options.onEnded,
    });
  }

  /** Play a full melody by pitch-shifting the cat's Sing (or fallback Normal) clip. */
  async startMelody(
    buffer: AudioBuffer,
    melody: PlaygroundMelody,
    options: {
      baseSemitones: number;
      backingTrack: boolean;
      onNote: (noteIndex: number, semitone: number | null) => void;
      onComplete: () => void;
    },
  ): Promise<void> {
    this.stopAll();
    await this.resume();

    const gen = ++this.melodyGeneration;
    const beatMs = (60 / melody.bpm) * 1000;
    let offsetMs = 0;

    melody.notes.forEach((note, index) => {
      const noteDurationMs = Math.max(120, note.beats * beatMs);
      const timer = setTimeout(() => {
        this.melodyTimers.delete(timer);
        if (this.melodyGeneration !== gen) return;

        options.onNote(index, note.semitone);

        if (note.semitone !== null) {
          // Keep overlapping notes clean by stopping the previous voice note cleanly
          this.stopActiveSourcesOnly();
          if (options.backingTrack) {
            this.playBackingTone(note.semitone, (noteDurationMs / 1000) * 0.95);
          }
          void this.playBuffer(buffer, {
            semitones: options.baseSemitones + note.semitone,
            maxDurationSec: Math.min(1.1, (noteDurationMs / 1000) * 1.05),
          });
        }
      }, offsetMs);

      this.melodyTimers.add(timer);
      offsetMs += noteDurationMs;
    });

    const endTimer = setTimeout(() => {
      this.melodyTimers.delete(endTimer);
      if (this.melodyGeneration !== gen) return;
      options.onComplete();
    }, offsetMs + 220);

    this.melodyTimers.add(endTimer);
  }

  getMouthLevel(): number {
    if (!this.analyser || !this.analyserData) return 0;
    this.analyser.getByteTimeDomainData(this.analyserData);
    return computeRmsMouthLevel(this.analyserData);
  }

  private stopActiveSourcesOnly(): void {
    for (const handle of this.activeSources) {
      handle.stop();
    }
    this.activeSources.clear();
  }

  stopAll(): void {
    this.melodyGeneration++;
    for (const timer of this.melodyTimers) {
      clearTimeout(timer);
    }
    this.melodyTimers.clear();
    this.stopActiveSourcesOnly();
  }

  clearCache(): void {
    this.bufferCache.clear();
  }

  dispose(): void {
    this.stopAll();
    this.bufferCache.clear();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      this.analyser = null;
      this.analyserData = null;
      this.masterGain = null;
      this.voiceGain = null;
      this.backingGain = null;
      void ctx.close().catch(() => {});
    }
  }
}
