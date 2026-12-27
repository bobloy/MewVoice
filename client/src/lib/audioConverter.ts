/**
 * Client-side audio conversion using the Web Audio API + Web Worker PCM encoder.
 * Converts any browser-supported audio format (WebM, MP4/AAC, MP3, WAV, etc.)
 * to mono 16-bit PCM 44100 Hz WAV — the format required by Mewgenics.
 *
 * This replaces the server-side pydub/ffmpeg pipeline, enabling deployment
 * to Cloudflare Workers where native binaries can't run.
 */

import { normalizeToLufs, encodeWavBuffer } from '@/lib/pcmProcessor';
import { AUDIO_REQUIREMENTS } from '@/types/voicepack';

const TARGET_SAMPLE_RATE = 44100;
const TARGET_CHANNELS = 1;
const TARGET_LUFS = -16.0;
const DEFAULT_MAX_PEAK_DBFS = -1.0;
const MAX_SAFE_PEAK_DBFS = -0.5;
const MIN_DURATION = 0.05;
const MAX_DURATION = 8;
const WORKER_ENCODE_TIMEOUT_MS = 30_000;

export interface ConversionResult {
  wavBlob: Blob;
  originalDuration: number;
  outputDuration: number;
}

interface PendingEncode {
  resolve: (buf: ArrayBuffer) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let encoderWorker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pending = new Map<number, PendingEncode>();

function failAllPending(error: Error) {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
  }
  pending.clear();
}

function getEncoderWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (!encoderWorker) {
    try {
      encoderWorker = new Worker(new URL('./audioEncoder.worker.ts', import.meta.url), {
        type: 'module',
      });
      encoderWorker.onmessage = (event: MessageEvent<{ id: number; wavBuffer?: ArrayBuffer; error?: string }>) => {
        if (!event.data || typeof event.data.id !== 'number') return;
        const { id, wavBuffer, error } = event.data;
        const entry = pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(id);
        if (error || !wavBuffer) {
          entry.reject(new Error(error || 'Worker encoding failed'));
        } else {
          entry.resolve(wavBuffer);
        }
      };
      encoderWorker.onerror = () => {
        workerFailed = true;
        encoderWorker?.terminate();
        encoderWorker = null;
        failAllPending(new Error('Audio encoder worker crashed'));
      };
    } catch {
      workerFailed = true;
      return null;
    }
  }
  return encoderWorker;
}

async function processInWorkerOrMain(
  samples: Float32Array,
  sampleRate: number,
  targetLufs: number,
  maxPeakDbfs: number,
): Promise<ArrayBuffer> {
  const worker = getEncoderWorker();
  if (!worker) {
    const normalized = normalizeToLufs(samples, targetLufs, maxPeakDbfs, sampleRate);
    return encodeWavBuffer(normalized, sampleRate);
  }

  const copy = new Float32Array(samples);
  const id = nextRequestId++;
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      workerFailed = true;
      encoderWorker?.terminate();
      encoderWorker = null;
      failAllPending(new Error('Audio encoder worker timed out'));
    }, WORKER_ENCODE_TIMEOUT_MS);

    pending.set(id, { resolve, reject, timer });
    worker.postMessage(
      { id, samples: copy, sampleRate, targetLufs, maxPeakDbfs },
      [copy.buffer],
    );
  }).catch((err) => {
    if (err instanceof Error && err.message.includes('timed out')) {
      throw err;
    }
    // Graceful fallback if the worker errors out mid-flight
    const normalized = normalizeToLufs(samples, targetLufs, maxPeakDbfs, sampleRate);
    return encodeWavBuffer(normalized, sampleRate);
  });
}

/**
 * Convert an audio Blob to game-ready mono 16-bit 44100 Hz WAV.
 * Performs resampling, mono mixdown, LUFS loudness normalization with peak ceiling,
 * and 16-bit PCM WAV encoding (offloaded to a Web Worker when available).
 */
export async function convertToGameWav(blob: Blob, volumeAdjustmentDb: number = 0): Promise<ConversionResult> {
  if (blob.size > AUDIO_REQUIREMENTS.maxDecodeBytes) {
    throw new Error('Audio file is too large to convert (max 10 MB).');
  }

  const arrayBuffer = await blob.arrayBuffer();

  const audioCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  let decoded: AudioBuffer;
  try {
    decoded = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    await audioCtx.close();
  }

  const originalDuration = decoded.duration;

  if (!Number.isFinite(originalDuration) || originalDuration < MIN_DURATION) {
    throw new Error(
      `Audio too short (${Number.isFinite(originalDuration) ? originalDuration.toFixed(2) : '0.00'}s). Minimum is ${MIN_DURATION}s.`,
    );
  }
  if (originalDuration > MAX_DURATION) {
    throw new Error(`Audio too long (${originalDuration.toFixed(2)}s). Maximum is ${MAX_DURATION}s.`);
  }

  const offlineCtx = new OfflineAudioContext(
    TARGET_CHANNELS,
    Math.ceil(decoded.duration * TARGET_SAMPLE_RATE),
    TARGET_SAMPLE_RATE,
  );

  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);

  const rendered = await offlineCtx.startRendering();
  const samples = rendered.getChannelData(0);

  const targetLufs = TARGET_LUFS + volumeAdjustmentDb;
  const maxPeakDbfs = volumeAdjustmentDb > 0 ? MAX_SAFE_PEAK_DBFS : DEFAULT_MAX_PEAK_DBFS;
  const wavBuffer = await processInWorkerOrMain(samples, TARGET_SAMPLE_RATE, targetLufs, maxPeakDbfs);

  return {
    wavBlob: new Blob([wavBuffer], { type: 'audio/wav' }),
    originalDuration,
    outputDuration: samples.length / TARGET_SAMPLE_RATE,
  };
}

/**
 * Encode Float32 samples as a 16-bit PCM WAV file.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  return new Blob([encodeWavBuffer(samples, sampleRate)], { type: 'audio/wav' });
}
