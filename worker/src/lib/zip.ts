/**
 * ZIP creation and reading utilities using JSZip.
 */
import JSZip from 'jszip';
import { generateVoiceGon } from './gon';

/**
 * The version of MewVoice that built this pack.
 * Updated by scripts/bump-version.js alongside the desktop app version.
 * The desktop app uses this to verify compatibility when loading a pack.
 */
export const MEWVOICE_TOOL_VERSION = '0.4.1';

/** Matches the 50 MB upload cap on POST /api/voicepacks/build to keep Worker memory bounded. */
export const MAX_PACK_ZIP_BYTES = 50 * 1024 * 1024;

/** Maximum number of entries allowed when inspecting a ZIP archive. */
export const MAX_ZIP_ENTRIES = 500;

/** Maximum uncompressed size allowed for a single preview WAV clip (2 MiB). */
export const MAX_PREVIEW_WAV_BYTES = 2 * 1024 * 1024;

export interface BuildMetadata {
  name: string;
  author: string;
  gender: string;
  description: string;
  pack_name: string;
  build_id: string;
  clip_counts: Record<string, number>;
  created_at: string;
  tool_version: string;
}

interface InternalJSZipObject extends JSZip.JSZipObject {
  _data?: {
    uncompressedSize?: number;
  };
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
}

/**
 * Stream-decompress a single ZIP entry while enforcing a strict uncompressed byte cap.
 */
async function extractEntryBounded(file: JSZip.JSZipObject, maxBytes: number): Promise<ArrayBuffer> {
  const internal = file as InternalJSZipObject;
  const declaredSize = internal._data?.uncompressedSize;
  if (typeof declaredSize === 'number' && declaredSize > maxBytes) {
    throw new Error(`ZIP entry exceeds maximum allowed uncompressed size (${maxBytes} bytes)`);
  }

  return new Promise<ArrayBuffer>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let settled = false;

    const stream = internal.internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        if (settled) return;
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          settled = true;
          stream.pause();
          chunks.length = 0;
          reject(new Error(`ZIP entry exceeds maximum allowed uncompressed size (${maxBytes} bytes)`));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (err) => {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        reject(err);
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        chunks.length = 0;
        resolve(out.buffer);
      })
      .resume();
  });
}

/**
 * Build a voice pack ZIP in memory.
 * Returns the ZIP as an ArrayBuffer ready for R2 upload.
 */
export async function buildVoicePackZip(
  packName: string,
  metadata: BuildMetadata,
  wavFiles: { action: string; index: number; data: ArrayBuffer }[],
): Promise<ArrayBuffer> {
  const zip = new JSZip();

  // Mewtator metadata and pack metadata
  const mewtatorMeta = {
    name: 'MewVoice Master Mod',
    description: 'Master mod for custom MewVoice packs',
    author: 'MewVoice Community',
    version: '1.0.0',
  };
  zip.file('description.json', JSON.stringify(mewtatorMeta, null, 2));
  // Mewgenics 1.2+ requires modinfo.gon in each mod folder
  zip.file('modinfo.gon', 'requires_version [1.0 1.1 1.2]\n');
  zip.file(`metadata_${packName}.json`, JSON.stringify(metadata, null, 2));

  // Group files by action for GON generation
  const actionFiles: Record<string, string[]> = {};
  for (const wf of wavFiles) {
    const wavName = `${wf.action.toLowerCase()}${wf.index}.wav`;
    if (!actionFiles[wf.action]) actionFiles[wf.action] = [];
    actionFiles[wf.action].push(wavName);
    zip.file(`audio/voices/${packName}/${wavName}`, wf.data);
  }

  // .gon file
  const gonContent = generateVoiceGon(
    packName,
    `voices/${packName}`,
    actionFiles,
    metadata.gender === 'female',
  );
  zip.file(`audio/voices/${packName}.gon`, gonContent);

  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

/**
 * Parse a ZIP archive ONCE, validate entry count, pick a matching WAV
 * (at a deterministic sorted index when clipIndex is provided, or randomly otherwise),
 * and decompress it with a strict uncompressed byte cap.
 */
export async function extractRandomPreviewWav(
  zipData: ArrayBuffer,
  actionFilter?: string,
  clipIndex?: number,
): Promise<ArrayBuffer | null> {
  if (zipData.byteLength > MAX_PACK_ZIP_BYTES) {
    throw new Error('ZIP exceeds maximum allowed size');
  }
  const zip = await JSZip.loadAsync(zipData);
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP exceeds maximum allowed entry count (${MAX_ZIP_ENTRIES})`);
  }

  const normalizedFilter = actionFilter ? actionFilter.toLowerCase() : '';
  const candidates: JSZip.JSZipObject[] = [];
  for (const file of entries) {
    if (file.dir) continue;
    if (!file.name.endsWith('.wav')) continue;
    if (normalizedFilter) {
      const fileName = file.name.split('/').pop() || '';
      if (!fileName.startsWith(normalizedFilter)) continue;
    }
    candidates.push(file);
  }

  if (candidates.length === 0) return null;

  let chosen: JSZip.JSZipObject;
  if (clipIndex !== undefined) {
    if (!Number.isInteger(clipIndex) || clipIndex < 0 || clipIndex >= candidates.length) {
      return null;
    }
    candidates.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    chosen = candidates[clipIndex];
  } else {
    chosen = candidates[Math.floor(Math.random() * candidates.length)];
  }

  return extractEntryBounded(chosen, MAX_PREVIEW_WAV_BYTES);
}

/**
 * List WAV files in a ZIP, optionally filtered by action prefix.
 */
export async function listWavFiles(zipData: ArrayBuffer, actionFilter?: string): Promise<string[]> {
  if (zipData.byteLength > MAX_PACK_ZIP_BYTES) {
    throw new Error('ZIP exceeds maximum allowed size');
  }
  const zip = await JSZip.loadAsync(zipData);
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP exceeds maximum allowed entry count (${MAX_ZIP_ENTRIES})`);
  }

  const wavFiles: string[] = [];
  for (const file of entries) {
    if (file.dir) continue;
    if (!file.name.endsWith('.wav')) continue;
    if (actionFilter) {
      const fileName = file.name.split('/').pop() || '';
      if (!fileName.startsWith(actionFilter.toLowerCase())) continue;
    }
    wavFiles.push(file.name);
  }

  return wavFiles;
}

/**
 * Extract a single file from a ZIP (bounded by MAX_PACK_ZIP_BYTES and MAX_ZIP_ENTRIES).
 */
export async function extractFile(zipData: ArrayBuffer, filePath: string): Promise<ArrayBuffer> {
  if (zipData.byteLength > MAX_PACK_ZIP_BYTES) {
    throw new Error('ZIP exceeds maximum allowed size');
  }
  const zip = await JSZip.loadAsync(zipData);
  if (Object.keys(zip.files).length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP exceeds maximum allowed entry count (${MAX_ZIP_ENTRIES})`);
  }
  const file = zip.file(filePath);
  if (!file) throw new Error(`File not found in ZIP: ${filePath}`);
  return extractEntryBounded(file, MAX_PACK_ZIP_BYTES);
}
