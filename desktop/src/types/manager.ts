export const CURRENT_SCHEMA_VERSION = 2;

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
    lastPatchHash: null,
    mutedBasePacks: [],
    profiles: [],
    activeProfileId: null,
  };
}

/**
 * Migrate persisted state from older schemas (v1 without schemaVersion/profiles)
 * to CURRENT_SCHEMA_VERSION without losing user data.
 */
export function migrateAppState(raw: Partial<AppState> | null | undefined): AppState {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object') return defaults;

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    packs: Array.isArray(raw.packs) ? raw.packs : [],
    mewtatorModRoot: typeof raw.mewtatorModRoot === 'string' ? raw.mewtatorModRoot : null,
    autoSync: Boolean(raw.autoSync),
    lastPatchHash: typeof raw.lastPatchHash === 'string' ? raw.lastPatchHash : null,
    mutedBasePacks: Array.isArray(raw.mutedBasePacks) ? raw.mutedBasePacks : [],
    profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
    activeProfileId: typeof raw.activeProfileId === 'string' ? raw.activeProfileId : null,
  };
}
