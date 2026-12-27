/**
 * Pure PCM audio processing (ITU-R BS.1770 K-weighted LUFS loudness measurement,
 * peak-limited LUFS normalization, and 16-bit mono PCM WAV encoding).
 *
 * Intentionally has no DOM / AudioContext dependencies so it can run inside a
 * Web Worker and in Node unit tests.
 */

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Compute BS.1770-4 K-weighting Stage 1 (high-shelf pre-filter) and Stage 2
 * (revised low-frequency B-weighting high-pass) coefficients for any sample rate.
 */
function kWeightingCoeffs(sampleRate: number): [BiquadCoeffs, BiquadCoeffs] {
  // Stage 1: pre-filter high shelf (f0 = 1681.974 Hz, G = +3.9998 dB, Q = 0.707175)
  const f0Shelf = 1681.974450955533;
  const gShelf = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f0Shelf) / sampleRate);
  const vH = Math.pow(10, gShelf / 20);
  const vB = Math.pow(vH, 0.4996667741545416);
  const a0Shelf = 1 + k1 / qShelf + k1 * k1;
  const stage1: BiquadCoeffs = {
    b0: (vH + (vB * k1) / qShelf + k1 * k1) / a0Shelf,
    b1: (2 * (k1 * k1 - vH)) / a0Shelf,
    b2: (vH - (vB * k1) / qShelf + k1 * k1) / a0Shelf,
    a1: (2 * (k1 * k1 - 1)) / a0Shelf,
    a2: (1 - k1 / qShelf + k1 * k1) / a0Shelf,
  };

  // Stage 2: RLB high-pass (f0 = 38.135 Hz, Q = 0.500327)
  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f0Hp) / sampleRate);
  const a0Hp = 1 + k2 / qHp + k2 * k2;
  const stage2: BiquadCoeffs = {
    b0: 1 / a0Hp,
    b1: -2 / a0Hp,
    b2: 1 / a0Hp,
    a1: (2 * (k2 * k2 - 1)) / a0Hp,
    a2: (1 - k2 / qHp + k2 * k2) / a0Hp,
  };

  return [stage1, stage2];
}

function applyBiquad(input: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

function meanSquareToLufs(ms: number): number {
  if (ms <= 0) return -Infinity;
  return -0.691 + 10 * Math.log10(ms);
}

/**
 * Measure integrated loudness (LUFS) for a mono signal using ITU-R BS.1770 K-weighting.
 * Clips shorter than one 400 ms block fall back to direct whole-clip K-weighted mean square.
 */
export function measureIntegratedLufs(samples: Float32Array, sampleRate = 44100): number {
  if (samples.length === 0) return -Infinity;
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return -Infinity;

  const [stage1, stage2] = kWeightingCoeffs(sampleRate);
  const weighted = applyBiquad(applyBiquad(samples, stage1), stage2);

  const blockSize = Math.max(1, Math.round(sampleRate * 0.4));
  if (weighted.length < blockSize) {
    let sumSq = 0;
    for (let i = 0; i < weighted.length; i++) {
      sumSq += weighted[i] * weighted[i];
    }
    return meanSquareToLufs(sumSq / weighted.length);
  }

  const hopSize = Math.max(1, Math.round(sampleRate * 0.1));
  const blockMeanSquares: number[] = [];
  for (let start = 0; start + blockSize <= weighted.length; start += hopSize) {
    let sumSq = 0;
    for (let i = start; i < start + blockSize; i++) {
      sumSq += weighted[i] * weighted[i];
    }
    blockMeanSquares.push(sumSq / blockSize);
  }

  // Absolute gate at -70 LUFS
  const absGateLinear = Math.pow(10, (-70 + 0.691) / 10);
  const aboveAbs = blockMeanSquares.filter((ms) => ms > absGateLinear);
  if (aboveAbs.length === 0) return -Infinity;

  const ungatedMean = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
  const ungatedLufs = meanSquareToLufs(ungatedMean);

  // Relative gate at ungated - 10 dB
  const relGateLinear = Math.pow(10, (ungatedLufs - 10 + 0.691) / 10);
  const aboveRel = aboveAbs.filter((ms) => ms > relGateLinear);
  if (aboveRel.length === 0) return ungatedLufs;

  const gatedMean = aboveRel.reduce((a, b) => a + b, 0) / aboveRel.length;
  return meanSquareToLufs(gatedMean);
}

/**
 * Normalize samples to `targetLufs` while capping peak level at `maxPeakDbfs`
 * so the output never clips. Returns a new Float32Array.
 */
export function normalizeToLufs(
  samples: Float32Array,
  targetLufs = -16,
  maxPeakDbfs = -1.0,
  sampleRate = 44100,
): Float32Array {
  const output = new Float32Array(samples.length);

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }

  if (peak === 0) return output;

  const lufs = measureIntegratedLufs(samples, sampleRate);
  if (!Number.isFinite(lufs)) {
    output.set(samples);
    return output;
  }

  const desiredGain = Math.pow(10, (targetLufs - lufs) / 20);
  const peakCeiling = Math.pow(10, maxPeakDbfs / 20);
  const peakCeilingGain = peakCeiling / peak;
  const gain = Math.min(desiredGain, peakCeilingGain);

  for (let i = 0; i < samples.length; i++) {
    output[i] = Math.max(-1, Math.min(1, samples[i] * gain));
  }
  return output;
}

/**
 * Encode Float32 mono samples as a 16-bit PCM WAV ArrayBuffer with TPDF dithering.
 */
export function encodeWavBuffer(samples: Float32Array, sampleRate = 44100): ArrayBuffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError('sampleRate must be a positive finite number');
  }
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const dataLength = samples.length * bytesPerSample;
  const headerLength = 44;
  const buffer = new ArrayBuffer(headerLength + dataLength);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeString(view, 8, 'WAVE');

  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);

  writeString(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    const dither = Math.random() - Math.random();
    const raw = (s < 0 ? s * 0x8000 : s * 0x7fff) + dither;
    view.setInt16(offset, Math.round(Math.max(-32768, Math.min(32767, raw))), true);
    offset += 2;
  }

  return buffer;
}

function writeString(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
