import { normalizeToLufs, encodeWavBuffer } from './pcmProcessor';

const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 192000;
const MAX_DURATION_SEC = 60;

interface EncodeRequest {
  id: number;
  samples: Float32Array;
  sampleRate: number;
  targetLufs: number;
  maxPeakDbfs: number;
}

self.onmessage = (event: MessageEvent<unknown>) => {
  const data = event.data;
  if (!data || typeof data !== 'object') {
    return;
  }

  const { id, samples, sampleRate, targetLufs, maxPeakDbfs } = data as Partial<EncodeRequest>;
  if (typeof id !== 'number' || !Number.isFinite(id)) {
    return;
  }

  if (
    !(samples instanceof Float32Array) ||
    typeof sampleRate !== 'number' ||
    !Number.isFinite(sampleRate) ||
    sampleRate < MIN_SAMPLE_RATE ||
    sampleRate > MAX_SAMPLE_RATE ||
    samples.length > sampleRate * MAX_DURATION_SEC ||
    typeof targetLufs !== 'number' ||
    !Number.isFinite(targetLufs) ||
    typeof maxPeakDbfs !== 'number' ||
    !Number.isFinite(maxPeakDbfs)
  ) {
    self.postMessage({ id, error: 'Invalid audio encoding payload' });
    return;
  }

  try {
    const normalized = normalizeToLufs(samples, targetLufs, maxPeakDbfs, sampleRate);
    const wavBuffer = encodeWavBuffer(normalized, sampleRate);
    self.postMessage({ id, wavBuffer }, { transfer: [wavBuffer] });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ id, error: message });
  }
};
