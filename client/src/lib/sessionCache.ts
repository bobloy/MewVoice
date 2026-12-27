/**
 * Persists the current pack-builder session to localStorage so recordings
 * survive an accidental page refresh.
 *
 * Blobs are serialized to base64 strings because localStorage only holds
 * plain text. Sessions exceeding 3 MB of raw audio are skipped to avoid
 * localStorage quota exhaustion, and persisted sessions expire after 7 days.
 */

import {
  VoicePack,
  VoiceAction,
  VoiceGender,
  AudioClip,
  VOICE_ACTIONS,
  AUDIO_REQUIREMENTS,
} from '@/types/voicepack';
import { validateAudioClip, generateClipId } from '@/lib/audio';

const SESSION_KEY = 'mewvoice_session';
export const MAX_SESSION_BYTES = 3 * 1024 * 1024;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/ogg',
  'audio/ogg;codecs=opus',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/aac',
  'audio/flac',
]);

interface SerializedClip {
  id: string;
  action: VoiceAction;
  base64: string;
  mimeType: string;
  duration: number;
  fileName: string;
  isValid: boolean;
  validationErrors: string[];
  validationWarnings: string[];
}

interface SerializedSession {
  name: string;
  author: string;
  gender: VoiceGender;
  description: string;
  clips: Record<VoiceAction, SerializedClip[]>;
  savedAt: number;
}

// --- helpers ---

export function sanitizeAudioMimeType(mimeType: unknown): string {
  if (typeof mimeType === 'string') {
    const normalized = mimeType.trim().toLowerCase();
    if (ALLOWED_AUDIO_MIME_TYPES.has(normalized)) {
      return normalized;
    }
  }
  return 'audio/webm';
}

function isValidSavedAt(savedAt: unknown, now = Date.now()): savedAt is number {
  return (
    typeof savedAt === 'number' &&
    Number.isFinite(savedAt) &&
    savedAt > 0 &&
    now - savedAt <= SESSION_TTL_MS
  );
}

function parseValidSession(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      clearSession();
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (!isValidSavedAt(obj.savedAt)) {
      clearSession();
      return null;
    }
    return obj;
  } catch {
    clearSession();
    return null;
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
}

// --- public API ---

/** Returns true if a non-expired saved session exists in localStorage. */
export function hasSession(): boolean {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return false;
  return parseValidSession(raw) !== null;
}

/** Returns the save date of the saved session, or null if absent/expired. */
export function sessionSavedAt(): Date | null {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  const parsed = parseValidSession(raw);
  if (!parsed) return null;
  return new Date(parsed.savedAt as number);
}

/** Removes the saved session from localStorage. */
export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

/**
 * Serializes the pack (including audio blobs) to localStorage.
 * Skips saving when total raw clip bytes exceed 3 MB, and silently fails
 * if the storage quota is exceeded.
 */
export async function saveSession(pack: VoicePack): Promise<void> {
  let totalRawBytes = 0;
  for (const action of VOICE_ACTIONS) {
    for (const clip of pack.clips[action]) {
      totalRawBytes += clip.blob.size;
    }
  }
  if (totalRawBytes > MAX_SESSION_BYTES) {
    return;
  }

  const serializedClips: Partial<Record<VoiceAction, SerializedClip[]>> = {};

  for (const action of VOICE_ACTIONS) {
    const clips = pack.clips[action];
    const serialized: SerializedClip[] = [];
    for (const clip of clips) {
      const base64 = await blobToBase64(clip.blob);
      serialized.push({
        id: clip.id,
        action: clip.action,
        base64,
        mimeType: sanitizeAudioMimeType(clip.blob.type),
        duration: clip.duration,
        fileName: clip.fileName,
        isValid: clip.isValid,
        validationErrors: clip.validationErrors,
        validationWarnings: clip.validationWarnings,
      });
    }
    serializedClips[action] = serialized;
  }

  const session: SerializedSession = {
    name: pack.name,
    author: pack.author,
    gender: pack.gender,
    description: pack.description,
    clips: serializedClips as Record<VoiceAction, SerializedClip[]>,
    savedAt: Date.now(),
  };

  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // QuotaExceededError: too much audio data; fail silently
  }
}

/**
 * Deserializes a previously saved session from localStorage.
 * Returns null if no session exists, the session has expired, or parsing fails.
 */
export async function loadSession(): Promise<VoicePack | null> {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;

  const session = parseValidSession(raw);
  if (!session) return null;

  const rawClips = session.clips;
  if (!rawClips || typeof rawClips !== 'object' || Array.isArray(rawClips)) {
    clearSession();
    return null;
  }

  const createdUrls: string[] = [];

  try {
    const clipsRecord = rawClips as Record<string, unknown>;
    const clips: Partial<Record<VoiceAction, AudioClip[]>> = {};
    let totalRestoredBytes = 0;
    let totalRestoredClips = 0;

    for (const action of VOICE_ACTIONS) {
      const rawActionClips = Array.isArray(clipsRecord[action])
        ? (clipsRecord[action] as unknown[]).slice(0, AUDIO_REQUIREMENTS.maxClipsPerAction)
        : [];
      const restored: AudioClip[] = [];

      for (const entry of rawActionClips) {
        if (totalRestoredClips >= AUDIO_REQUIREMENTS.maxTotalClips) break;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const sc = entry as Record<string, unknown>;
        if (typeof sc.base64 !== 'string' || sc.base64.length === 0) continue;

        const mimeType = sanitizeAudioMimeType(sc.mimeType);
        const blob = base64ToBlob(sc.base64, mimeType);
        if (totalRestoredBytes + blob.size > MAX_SESSION_BYTES) continue;

        const duration =
          typeof sc.duration === 'number' && Number.isFinite(sc.duration) && sc.duration >= 0
            ? sc.duration
            : 0;
        const validation = validateAudioClip(blob, duration, action);
        const persistedIsValid = typeof sc.isValid === 'boolean' ? sc.isValid : false;
        const isValid = persistedIsValid && validation.valid;

        const persistedErrors = Array.isArray(sc.validationErrors)
          ? sc.validationErrors.filter((e): e is string => typeof e === 'string')
          : [];
        const validationErrors =
          validation.errors.length > 0
            ? validation.errors
            : isValid
              ? []
              : persistedErrors.length > 0
                ? persistedErrors
                : ['Clip failed validation'];

        const url = URL.createObjectURL(blob);
        createdUrls.push(url);
        totalRestoredBytes += blob.size;
        totalRestoredClips += 1;

        restored.push({
          id: typeof sc.id === 'string' && sc.id.trim() ? sc.id : generateClipId(),
          action,
          blob,
          url,
          duration,
          fileName:
            typeof sc.fileName === 'string' && sc.fileName.trim()
              ? sc.fileName
              : `${action.toLowerCase()}.webm`,
          isValid,
          validationErrors,
          validationWarnings: validation.warnings,
        });
      }

      clips[action] = restored;
    }

    const gender: VoiceGender =
      session.gender === 'male' || session.gender === 'female' ? session.gender : 'male';

    return {
      name: typeof session.name === 'string' ? session.name.slice(0, 50) : '',
      author: typeof session.author === 'string' ? session.author.slice(0, 100) : '',
      gender,
      description: typeof session.description === 'string' ? session.description.slice(0, 200) : '',
      clips: clips as Record<VoiceAction, AudioClip[]>,
    };
  } catch {
    for (const url of createdUrls) {
      URL.revokeObjectURL(url);
    }
    clearSession();
    return null;
  }
}
