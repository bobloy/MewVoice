/**
 * WAV header validation for Cloudflare Worker.
 * Validates that uploaded files are mono 16-bit 44100 Hz PCM WAV.
 */

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  duration: number;
  dataSize: number;
}

const MAX_WAV_BYTES = 1024 * 1024; // 1 MiB (10s mono 16-bit 44100Hz is ~882 KB)
const MAX_TRAILING_BYTES = 65536; // 64 KiB max trailing metadata beyond data chunk

/**
 * Parse and validate a WAV file header.
 * Returns info on success, throws on invalid format.
 */
export function validateWav(data: ArrayBuffer): WavInfo {
  if (data.byteLength < 44) {
    throw new Error('File too small to be a valid WAV');
  }
  if (data.byteLength > MAX_WAV_BYTES) {
    throw new Error('WAV file too large (max 1 MB)');
  }

  const view = new DataView(data);

  // RIFF header
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (riff !== 'RIFF') {
    throw new Error('Not a WAV file (missing RIFF header)');
  }

  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (wave !== 'WAVE') {
    throw new Error('Not a WAV file (missing WAVE format)');
  }

  // fmt chunk
  const fmt = String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15));
  if (fmt !== 'fmt ') {
    throw new Error('Invalid WAV (missing fmt chunk)');
  }

  const fmtSize = view.getUint32(16, true);
  if (fmtSize < 16 || 20 + fmtSize > data.byteLength) {
    throw new Error('Invalid WAV (invalid fmt chunk size)');
  }

  const audioFormat = view.getUint16(20, true);
  if (audioFormat === 3) {
    throw new Error(
      'Invalid WAV format: IEEE Float PCM (format 3) is not supported. ' +
      'Please re-export your audio as 16-bit integer PCM (format 1).',
    );
  }
  if (audioFormat === 6 || audioFormat === 7) {
    throw new Error(
      `Invalid WAV format: ${audioFormat === 6 ? 'A-law' : 'μ-law'} encoding is not supported. ` +
      'Please re-export your audio as 16-bit integer PCM.',
    );
  }
  if (audioFormat !== 1) {
    throw new Error(
      `Invalid WAV format (got ${audioFormat}, expected PCM=1). ` +
      'Please re-export your audio as 16-bit integer PCM.',
    );
  }

  const channels = view.getUint16(22, true);
  if (channels !== 1) {
    throw new Error(`Expected mono (1 channel), got ${channels} channels`);
  }

  const sampleRate = view.getUint32(24, true);
  if (sampleRate !== 44100) {
    throw new Error(`Expected 44100 Hz sample rate, got ${sampleRate} Hz`);
  }

  const bitsPerSample = view.getUint16(34, true);
  if (bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit audio, got ${bitsPerSample}-bit`);
  }

  const byteRate = view.getUint32(28, true);
  if (byteRate !== 88200) {
    throw new Error(`Expected 88200 byte rate, got ${byteRate}`);
  }

  const blockAlign = view.getUint16(32, true);
  if (blockAlign !== 2) {
    throw new Error(`Expected block align of 2, got ${blockAlign}`);
  }

  // Walk RIFF chunks starting immediately after the fmt chunk (padded to even offset)
  let chunkOffset = 20 + fmtSize + (fmtSize & 1);
  let dataOffset = -1;
  let dataSize = 0;

  while (chunkOffset + 8 <= data.byteLength) {
    const chunkId = String.fromCharCode(
      view.getUint8(chunkOffset), view.getUint8(chunkOffset + 1),
      view.getUint8(chunkOffset + 2), view.getUint8(chunkOffset + 3),
    );
    const chunkSize = view.getUint32(chunkOffset + 4, true);
    const chunkEnd = chunkOffset + 8 + chunkSize;

    if (chunkId === 'data') {
      if (chunkEnd > data.byteLength) {
        throw new Error('Invalid WAV (data chunk extends past end of file)');
      }
      dataOffset = chunkOffset;
      dataSize = chunkSize;
      break;
    }

    if (chunkEnd > data.byteLength) {
      throw new Error('Invalid WAV (truncated chunk)');
    }

    // RIFF chunks with odd sizes are followed by a 1-byte pad
    chunkOffset = chunkEnd + (chunkSize & 1);
  }

  if (dataOffset === -1 || dataSize === 0) {
    throw new Error('Invalid WAV (missing data chunk)');
  }

  const dataEnd = dataOffset + 8 + dataSize;
  if (dataEnd > data.byteLength) {
    throw new Error('Invalid WAV (data chunk extends past end of file)');
  }

  if (data.byteLength - dataEnd > MAX_TRAILING_BYTES) {
    throw new Error('Invalid WAV (excessive trailing data after audio payload)');
  }

  const bytesPerSample = bitsPerSample / 8;
  const numSamples = dataSize / (channels * bytesPerSample);
  const duration = numSamples / sampleRate;

  if (duration < 0.05) {
    throw new Error(`Audio too short (${duration.toFixed(2)}s). Minimum is 0.05s.`);
  }
  if (duration > 10) {
    throw new Error(`Audio too long (${duration.toFixed(2)}s). Maximum is 10s.`);
  }

  return { sampleRate, channels, bitsPerSample, duration, dataSize };
}
