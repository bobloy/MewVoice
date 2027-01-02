import type { AppState, InstalledVoicePack } from '@/types/manager';
import { createDefaultState, migrateAppState } from '@/types/manager';
import type { CommunityLibraryFilters, CommunityLibraryResult, PackDownloadProgress } from '@/types/library';

/**
 * Typed error raised when a Tauri IPC command rejects.
 */
export class TauriCommandError extends Error {
  readonly command: string;
  readonly cause?: unknown;

  constructor(command: string, message: string, cause?: unknown) {
    super(message);
    this.name = 'TauriCommandError';
    this.command = command;
    this.cause = cause;
  }
}

/**
 * Check if we're running inside the Tauri webview (vs. a plain browser).
 * When running `npm run dev:web` (Vite only), Tauri APIs aren't available.
 */
function isTauri(): boolean {
  return '__TAURI_INTERNALS__' in window;
}

const WEB_API_BASE = '/api';
const REMOTE_API_BASE = 'https://mewvoice.com/api';

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new TauriCommandError(cmd, message, err);
  }
}

// ── State persistence ──

export async function loadState(): Promise<AppState> {
  if (!isTauri()) return createDefaultState();
  const json = await tauriInvoke<string>('load_state');
  return migrateAppState(JSON.parse(json));
}

export async function saveState(state: AppState): Promise<void> {
  if (!isTauri()) return;
  await tauriInvoke('save_state', { state: JSON.stringify(state) });
}

// ── Path detection ──

export async function pickFolder(): Promise<string | null> {
  if (!isTauri()) {
    return window.prompt('Enter mod folder path:');
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({ directory: true, multiple: false });
  return selected;
}

export async function validateModPath(path: string): Promise<boolean> {
  if (!isTauri()) return true;
  return tauriInvoke<boolean>('validate_mod_path', { path });
}

export async function detectModPaths(): Promise<string[]> {
  if (!isTauri()) return [];
  return tauriInvoke<string[]>('detect_mod_paths');
}

// ── Game process guard ──

export async function isGameRunning(): Promise<boolean> {
  if (!isTauri()) return false;
  return tauriInvoke<boolean>('is_game_running');
}

// ── Patch generation ──

export type RestoreVanillaResult = 'already_clean' | 'removed' | 'cleaned' | 'preserved';

export async function readVoicePatch(modRoot: string): Promise<string | null> {
  if (!isTauri()) return null;
  return tauriInvoke<string | null>('read_voice_patch', { modRoot });
}

export async function writeVoicePatch(
  modRoot: string,
  content: string,
): Promise<void> {
  if (!isTauri()) {
    console.log('[mock] writeVoicePatch to', modRoot, '\n', content);
    return;
  }
  await tauriInvoke('write_voice_patch', { modRoot, content });
}

export async function restoreVanillaVoices(
  modRoot: string,
): Promise<RestoreVanillaResult> {
  if (!isTauri()) return 'already_clean';
  return tauriInvoke<RestoreVanillaResult>('restore_vanilla_voices', { modRoot });
}

// ── Local Pack Doctor & optional chat emote manifest ──

export interface PackAudioReport {
  analyzedWavClips: number;
  skippedCompressedClips: number;
  clippingClips: string[];
  loudClips: string[];
  quietClips: string[];
  avgLufs: number | null;
  maxPeakDbfs: number | null;
  warnings: string[];
}

export async function diagnosePackAudio(
  modRoot: string,
  folderName: string,
): Promise<PackAudioReport> {
  if (!isTauri()) {
    return {
      analyzedWavClips: 0,
      skippedCompressedClips: 0,
      clippingClips: [],
      loudClips: [],
      quietClips: [],
      avgLufs: null,
      maxPeakDbfs: null,
      warnings: [],
    };
  }
  const json = await tauriInvoke<string>('diagnose_pack_audio', { modRoot, folderName });
  return JSON.parse(json);
}

export interface EmotePackInput {
  id: string;
  name: string;
  gender: 'male' | 'female';
  frequency: number;
}

export async function writeEmoteManifest(
  modRoot: string,
  enabled: boolean,
  packs: EmotePackInput[],
): Promise<'written' | 'disabled'> {
  if (!isTauri()) return enabled ? 'written' : 'disabled';
  return tauriInvoke<'written' | 'disabled'>('write_emote_manifest', {
    modRoot,
    enabled,
    packs,
  });
}

// ── Pack installation ──

export async function installPack(
  zipPath: string,
  modRoot: string,
): Promise<InstalledVoicePack> {
  if (!isTauri()) throw new Error('Pack installation requires the desktop app');
  const json = await tauriInvoke<string>('install_pack', { zipPath, modRoot });
  return JSON.parse(json);
}

export async function uninstallPack(
  modRoot: string,
  folderName: string,
): Promise<void> {
  if (!isTauri()) throw new Error('Pack uninstall requires the desktop app');
  await tauriInvoke('uninstall_pack', { modRoot, folderName });
}

// ── Scanning & local preview ──

export async function scanInstalledPacks(
  modRoot: string,
): Promise<InstalledVoicePack[]> {
  if (!isTauri()) return [];
  const json = await tauriInvoke<string>('scan_installed_packs', { modRoot });
  return JSON.parse(json);
}

export async function readPackPreviewClip(
  modRoot: string,
  folderName: string,
): Promise<{ fileName: string; mimeType: string; dataBase64: string }> {
  if (!isTauri()) throw new Error('Local audio preview requires the desktop app');
  const json = await tauriInvoke<string>('read_pack_preview_clip', { modRoot, folderName });
  return JSON.parse(json);
}

// ── Community library (desktop-safe path via Tauri invoke) ──

function buildLibraryQuery(
  filters: CommunityLibraryFilters,
  offset: number,
  limit: number,
  cursor?: string | null,
): string {
  const params = new URLSearchParams();
  if (cursor) {
    params.set('cursor', cursor);
  } else {
    params.set('offset', String(offset));
  }
  params.set('limit', String(limit));
  params.set('sort', filters.sort);
  if (filters.order === 'asc') params.set('order', 'asc');
  if (filters.q) params.set('q', filters.q);
  if (filters.gender !== 'all') params.set('gender', filters.gender);
  return params.toString();
}

export async function listCommunityPacks(
  filters: CommunityLibraryFilters,
  offset = 0,
  limit = 20,
  cursor?: string | null,
): Promise<CommunityLibraryResult> {
  if (isTauri()) {
    const json = await tauriInvoke<string>('list_remote_packs', {
      sort: filters.sort,
      order: filters.order ?? 'desc',
      q: filters.q,
      gender: filters.gender,
      offset,
      limit,
      cursor: cursor ?? null,
    });
    return JSON.parse(json);
  }

  const query = buildLibraryQuery(filters, offset, limit, cursor);
  const response = await fetch(`${WEB_API_BASE}/voicepacks?${query}`);
  if (!response.ok) throw new Error('Failed to load community packs');
  return response.json();
}

const REMOTE_PACK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function assertValidPackId(packId: string): string {
  if (!REMOTE_PACK_ID_PATTERN.test(packId)) {
    throw new Error(`Invalid pack ID: "${packId}"`);
  }
  return packId;
}

export function getCommunityPreviewUrl(
  packId: string,
  action?: string,
  clipIndex?: number,
): string {
  const validPackId = assertValidPackId(packId);
  const apiBase = isTauri() ? REMOTE_API_BASE : WEB_API_BASE;
  const params = new URLSearchParams();
  if (action) {
    params.set('action', action);
    if (typeof clipIndex === 'number' && Number.isInteger(clipIndex) && clipIndex >= 0) {
      params.set('index', String(clipIndex));
    }
  }
  const qs = params.toString();
  return `${apiBase}/voicepacks/${encodeURIComponent(validPackId)}/preview${qs ? `?${qs}` : ''}`;
}

export async function installPublishedPack(packId: string, modRoot: string): Promise<InstalledVoicePack> {
  const validPackId = assertValidPackId(packId);
  if (!isTauri()) {
    throw new Error('Published pack installation requires the desktop app');
  }
  const json = await tauriInvoke<string>('download_and_install_pack', { packId: validPackId, modRoot });
  return JSON.parse(json);
}

export async function onPackDownloadProgress(
  handler: (progress: PackDownloadProgress) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<PackDownloadProgress>('pack-download-progress', (event) => {
    handler(event.payload);
  });
}
