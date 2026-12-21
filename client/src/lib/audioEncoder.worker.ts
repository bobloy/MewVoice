import { normalizeToLufs, encodeWavBuffer } from './pcmProcessor';

interface EncodeRequest {
  id: number;
  samples: Float32Array;
  sampleRate: number;
  targetLufs: number;
  maxPeakDbfs: number;
}

self.onmessage = (event: MessageEvent<EncodeRequest>) => {
  const { id, samples, sampleRate, targetLufs, maxPeakDbfs } = event.data;
  try {
    const normalized = normalizeToLufs(samples, targetLufs, maxPeakDbfs, sampleRate);
    const wavBuffer = encodeWavBuffer(normalized, sampleRate);
    self.postMessage({ id, wavBuffer }, { transfer: [wavBuffer] });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ id, error: message });
  }
};
