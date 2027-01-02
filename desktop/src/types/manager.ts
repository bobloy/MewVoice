export const CURRENT_SCHEMA_VERSION = 2;
export const SAFE_VOICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_VOICE_FREQUENCY = 9999;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidVoiceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    SAFE_VOICE_ID_PATTERN.test(value) &&
    !DANGEROUS_KEYS.has(value)
  );
}

export function sanitizeFrequency(value: unknown, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const intVal = Math.trunc(value);
  if (intVal < 0) return 0;
  if (intVal > MAX_VOICE_FREQUENCY) return MAX_VOICE_FREQUENCY;
  return intVal;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeClipCounts(raw: unknown): Record<string, number> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const clean: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
      clean[key] = val;
    }
  }
  return clean;
}

function sanitizeInstalledPack(raw: unknown): InstalledVoicePack | null {
  if (!isPlainObject(raw)) return null;
  if (!isValidVoiceId(raw.id) || !isValidVoiceId(raw.folderName)) {
    return null;
  }

  const name = typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : raw.id;
  const gonFileName =
    typeof raw.gonFileName === 'string' && raw.gonFileName.length > 0
      ? raw.gonFileName
      : `${raw.folderName}.gon`;
  const clipCounts = sanitizeClipCounts(raw.clipCounts);
  const packDoctorWarnings = Array.isArray(raw.packDoctorWarnings)
    ? raw.packDoctorWarnings
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, 16)
    : undefined;

  const pack: InstalledVoicePack = {
    id: raw.id,
    name,
    folderName: raw.folderName,
    gonFileName,
    author: typeof raw.author === 'string' ? raw.author : '',
    gender: raw.gender === 'female' ? 'female' : 'male',
    description: typeof raw.description === 'string' ? raw.description : '',
    isEnabled: typeof raw.isEnabled === 'boolean' ? raw.isEnabled : true,
    frequency: sanitizeFrequency(raw.frequency, 1),
    isBasePack: typeof raw.isBasePack === 'boolean' ? raw.isBasePack : false,
    installedAt: typeof raw.installedAt === 'string' ? raw.installedAt : '',
  };

  if (clipCounts !== undefined) {
    pack.clipCounts = clipCounts;
  }
  if (packDoctorWarnings && packDoctorWarnings.length > 0) {
    pack.packDoctorWarnings = packDoctorWarnings;
  }

  return pack;
}

function sanitizeVoiceIdArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (isValidVoiceId(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function sanitizeFrequenciesMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, val] of Object.entries(raw)) {
    if (!isValidVoiceId(key)) continue;
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = sanitizeFrequency(val, 0);
    }
  }
  return out;
}

function sanitizeVoiceProfile(raw: unknown): VoiceProfile | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) return null;
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) return null;

  return {
    id: raw.id,
    name: raw.name,
    enabledPackIds: sanitizeVoiceIdArray(raw.enabledPackIds),
    frequencies: sanitizeFrequenciesMap(raw.frequencies),
    mutedBasePacks: sanitizeVoiceIdArray(raw.mutedBasePacks),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

/** A voice pack installed in the Mewtator mod folder */
export interface InstalledVoicePack {
  /** MUST equal description.json title — the game's voice_set ID */
  id: string;
  /** Human-readable display name */
  name: string;
  /** Filesystem folder name under audio/voices/ */
  folderName: string;
  /** Voice .gon filename (e.g. "cool_cat.gon") */
  gonFileName: string;
  author: string;
  gender: 'male' | 'female';
  description: string;
  /** Include in generated catgen.gon.patch? */
  isEnabled: boolean;
  /** Catgen weight — higher = more likely to spawn (default: 1) */
  frequency: number;
  /** True = from base game/mod (read-only, future use) */
  isBasePack: boolean;
  /** ISO timestamp */
  installedAt: string;
  /** Optional clip counts from metadata */
  clipCounts?: Record<string, number>;
  /** Non-blocking local Pack Doctor loudness/clipping/format warnings */
  packDoctorWarnings?: string[];
}

/** A saved voice configuration loadout */
export interface VoiceProfile {
  id: string;
  name: string;
  enabledPackIds: string[];
  frequencies: Record<string, number>;
  mutedBasePacks: string[];
  updatedAt: string;
}

/** Full app state, persisted locally as JSON */
export interface AppState {
  schemaVersion: number;
  packs: InstalledVoicePack[];
  /** Root of Mewtator mods directory, e.g. .../Mewgenics/mods/ */
  mewtatorModRoot: string | null;
  /** Auto-regenerate patch on any change (default: false) */
  autoSync: boolean;
  /** Write optional mewvoice.emotes.v1 manifest for companion chat mods (default: true) */
  emoteManifestEnabled: boolean;
  /** SHA-256 hash of last written patch file for dirty detection */
  lastPatchHash: string | null;
  /** IDs of base game voice packs that are muted (weight set to 0) */
  mutedBasePacks: string[];
  /** Saved loadout profiles */
  profiles: VoiceProfile[];
  /** Currently applied profile id, if any */
  activeProfileId: string | null;
}

/** Create a fresh default state */
export function createDefaultState(): AppState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    packs: [],
    mewtatorModRoot: null,
    autoSync: false,
    emoteManifestEnabled: true,
    lastPatchHash: null,
    mutedBasePacks: [],
    profiles: [],
    activeProfileId: null,
  };
}

/**
 * Migrate persisted state from older schemas (v1 without schemaVersion/profiles)
 * to CURRENT_SCHEMA_VERSION without losing valid user data, sanitizing every field.
 */
export function migrateAppState(raw: unknown): AppState {
  const defaults = createDefaultState();
  if (!isPlainObject(raw)) return defaults;

  const packs = Array.isArray(raw.packs)
    ? raw.packs.map(sanitizeInstalledPack).filter((p): p is InstalledVoicePack => p !== null)
    : [];

  const mutedBasePacks = sanitizeVoiceIdArray(raw.mutedBasePacks);

  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles.map(sanitizeVoiceProfile).filter((p): p is VoiceProfile => p !== null)
    : [];

  const activeProfileId =
    typeof raw.activeProfileId === 'string' && profiles.some((p) => p.id === raw.activeProfileId)
      ? raw.activeProfileId
      : null;

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    packs,
    mewtatorModRoot: typeof raw.mewtatorModRoot === 'string' ? raw.mewtatorModRoot : null,
    autoSync: typeof raw.autoSync === 'boolean' ? raw.autoSync : false,
    emoteManifestEnabled:
      typeof raw.emoteManifestEnabled === 'boolean' ? raw.emoteManifestEnabled : true,
    lastPatchHash: typeof raw.lastPatchHash === 'string' ? raw.lastPatchHash : null,
    mutedBasePacks,
    profiles,
    activeProfileId,
  };
}
