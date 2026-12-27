/**
 * Lightweight procedural Demo Cat voice synthesizer.
 * Lets users try out the Cat Playground (all 9 actions + singing) even before
 * recording clips or installing a voice pack, with zero external audio assets.
 */

import type { VoiceAction } from '@/types/voicepack';

const SAMPLE_RATE = 44100;

function seededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function envelope(t: number, duration: number, attack: number, release: number): number {
  if (t < 0 || t > duration) return 0;
  const a = attack > 0 ? Math.min(1, t / attack) : 1;
  const r = release > 0 ? Math.min(1, (duration - t) / release) : 1;
  return a * r;
}

/** Synthesize a mono Float32Array waveform for one of the 9 MewVoice actions. */
export function synthesizeDemoSamples(
  action: VoiceAction,
  sampleRate = SAMPLE_RATE,
): Float32Array<ArrayBuffer> {
  const durations: Record<VoiceAction, number> = {
    Normal: 0.52,
    Hit: 0.28,
    Angry: 0.68,
    Happy: 0.5,
    Death: 1.15,
    Sad: 0.78,
    Hiss: 0.58,
    Purr: 1.05,
    Sing: 0.42,
  };

  const duration = durations[action];
  const length = Math.max(1, Math.floor(duration * sampleRate));
  const out = new Float32Array(new ArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT));
  const rand = seededNoise(action.charCodeAt(0) * 97 + length);

  let phase = 0;
  let phase2 = 0;
  let lpNoise = 0;

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const p = t / duration;
    let sample = 0;

    switch (action) {
      case 'Normal': {
        // Playful rising-then-falling "mrrow"
        const freq = 390 + 220 * Math.sin(Math.PI * Math.pow(p, 0.75)) - 70 * p;
        phase += (2 * Math.PI * freq) / sampleRate;
        const body = 0.65 * Math.sin(phase) + 0.25 * Math.sin(phase * 2) + 0.1 * Math.sin(phase * 3);
        const formant = 0.8 + 0.2 * Math.sin(2 * Math.PI * 6 * t);
        sample = body * formant * envelope(t, duration, 0.04, 0.12) * 0.42;
        break;
      }
      case 'Hit': {
        // Sharp startled squeak-yelp
        const freq = 960 - 480 * Math.pow(p, 0.6);
        phase += (2 * Math.PI * freq) / sampleRate;
        const body = 0.6 * Math.sin(phase) + 0.3 * Math.sin(phase * 2.02) + 0.15 * rand();
        sample = body * envelope(t, duration, 0.008, 0.09) * 0.48;
        break;
      }
      case 'Angry': {
        // Low raspy growl-yowl with rough modulation
        const freq = 205 + 115 * Math.sin(Math.PI * p) + 18 * Math.sin(2 * Math.PI * 28 * t);
        phase += (2 * Math.PI * freq) / sampleRate;
        const saw = 0.55 * Math.sin(phase) + 0.3 * Math.sin(phase * 2) + 0.2 * Math.sin(phase * 3);
        const rasp = 0.65 + 0.35 * Math.sin(2 * Math.PI * 34 * t);
        sample = (saw * rasp + 0.08 * rand()) * envelope(t, duration, 0.03, 0.14) * 0.44;
        break;
      }
      case 'Happy': {
        // Bright chirpy double-trill "prrr-mrrp!"
        const firstBurst = envelope(t, 0.22, 0.02, 0.05);
        const secondBurst = envelope(t - 0.2, 0.3, 0.02, 0.08);
        const freq = t < 0.2 ? 480 + 240 * (t / 0.2) : 560 + 280 * Math.sin(Math.PI * ((t - 0.2) / 0.3));
        phase += (2 * Math.PI * freq) / sampleRate;
        const trill = 0.8 + 0.2 * Math.sin(2 * Math.PI * 22 * t);
        const body = 0.7 * Math.sin(phase) + 0.25 * Math.sin(phase * 2);
        sample = body * trill * Math.max(firstBurst, secondBurst) * 0.42;
        break;
      }
      case 'Death': {
        // Dramatic descending theatrical wail
        const freq = 590 * Math.pow(0.32, p) + 14 * Math.sin(2 * Math.PI * 7.5 * t);
        phase += (2 * Math.PI * freq) / sampleRate;
        const body = 0.6 * Math.sin(phase) + 0.28 * Math.sin(phase * 2) + 0.12 * Math.sin(phase * 3);
        sample = body * envelope(t, duration, 0.04, 0.28) * 0.42;
        break;
      }
      case 'Sad': {
        // Drooping whimpering meow
        const freq = 510 - 205 * Math.pow(p, 0.85) + 9 * Math.sin(2 * Math.PI * 5.5 * t);
        phase += (2 * Math.PI * freq) / sampleRate;
        const body = 0.75 * Math.sin(phase) + 0.2 * Math.sin(phase * 2);
        sample = body * envelope(t, duration, 0.06, 0.2) * 0.38;
        break;
      }
      case 'Hiss': {
        // High-pass breathy hiss with sharp burst
        const n = rand();
        lpNoise += 0.38 * (n - lpNoise);
        const hpNoise = n - lpNoise * 0.85;
        sample = hpNoise * envelope(t, duration, 0.015, 0.18) * 0.46;
        break;
      }
      case 'Purr': {
        // Warm rhythmic 26 Hz purr pulse
        const carrier = 95 + 15 * Math.sin(2 * Math.PI * 1.4 * t);
        phase += (2 * Math.PI * carrier) / sampleRate;
        phase2 += (2 * Math.PI * 26) / sampleRate;
        const pulse = 0.5 + 0.5 * Math.sin(phase2);
        const rumble = (0.65 * Math.sin(phase) + 0.35 * Math.sin(phase * 2) + 0.12 * rand()) * pulse;
        sample = rumble * envelope(t, duration, 0.08, 0.18) * 0.4;
        break;
      }
      case 'Sing': {
        // Clean musical "mew" pitched cleanly at C4 (261.63 Hz) so melodies stay in tune
        const baseFreq = 261.63 * (1 + 0.025 * Math.sin(2 * Math.PI * 5.8 * t));
        phase += (2 * Math.PI * baseFreq) / sampleRate;
        // Vowel-like warm harmonics
        const vocal =
          0.56 * Math.sin(phase) +
          0.28 * Math.sin(phase * 2) +
          0.11 * Math.sin(phase * 3) +
          0.05 * Math.sin(phase * 4);
        sample = vocal * envelope(t, duration, 0.025, 0.1) * 0.44;
        break;
      }
    }

    out[i] = Math.max(-0.95, Math.min(0.95, sample));
  }

  return out;
}

export function createDemoActionBuffer(ctx: AudioContext, action: VoiceAction): AudioBuffer {
  const samples = synthesizeDemoSamples(action, ctx.sampleRate || SAMPLE_RATE);
  const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate || SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  return buffer;
}
