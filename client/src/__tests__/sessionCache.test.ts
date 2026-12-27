import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  hasSession,
  sessionSavedAt,
  saveSession,
  loadSession,
  clearSession,
  MAX_SESSION_BYTES,
  SESSION_TTL_MS,
  sanitizeAudioMimeType,
} from '@/lib/sessionCache';
import { VOICE_ACTIONS, VoiceAction, VoicePack, AudioClip } from '@/types/voicepack';

const SESSION_KEY = 'mewvoice_session';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makePack(clipsOverride: Partial<Record<VoiceAction, AudioClip[]>> = {}): VoicePack {
  const clips = Object.fromEntries(
    VOICE_ACTIONS.map((a) => [a, clipsOverride[a] ?? []]),
  ) as Record<VoiceAction, AudioClip[]>;
  return {
    name: 'Alley Cat',
    author: 'Tester',
    gender: 'female',
    description: 'Grumpy meow',
    clips,
  };
}

function makeClip(size = 64, type = 'audio/wav', duration = 0.8): AudioClip {
  const blob = new Blob([new Uint8Array(size)], { type });
  return {
    id: 'clip_1',
    action: 'Normal',
    blob,
    url: 'blob:initial',
    duration,
    fileName: 'normal_1.wav',
    isValid: true,
    validationErrors: [],
    validationWarnings: [],
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sessionCache', () => {
  it('saves and loads a valid session round-trip', async () => {
    const pack = makePack({ Normal: [makeClip(128, 'audio/wav', 0.9)] });
    await saveSession(pack);

    expect(hasSession()).toBe(true);
    expect(sessionSavedAt()).toBeInstanceOf(Date);

    const loaded = await loadSession();
    expect(loaded).not.toBeNull();
    expect(loaded!.name).toBe('Alley Cat');
    expect(loaded!.gender).toBe('female');
    expect(loaded!.clips.Normal).toHaveLength(1);
    expect(loaded!.clips.Normal[0].blob.type).toBe('audio/wav');
    expect(loaded!.clips.Normal[0].blob.size).toBe(128);
    expect(loaded!.clips.Normal[0].isValid).toBe(true);

    URL.revokeObjectURL(loaded!.clips.Normal[0].url);
    clearSession();
    expect(hasSession()).toBe(false);
  });

  it('skips saveSession when total raw clip bytes exceed 3 MB', async () => {
    const oversizedClip = makeClip(MAX_SESSION_BYTES + 1, 'audio/wav', 1.0);
    await saveSession(makePack({ Normal: [oversizedClip] }));

    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    expect(hasSession()).toBe(false);
  });

  it('expires and clears sessions older than 7 days in hasSession and loadSession', async () => {
    const expiredPayload = {
      name: 'Old Cat',
      author: 'Tester',
      gender: 'male',
      description: '',
      clips: {},
      savedAt: Date.now() - SESSION_TTL_MS - 1000,
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(expiredPayload));

    expect(hasSession()).toBe(false);
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();

    localStorage.setItem(SESSION_KEY, JSON.stringify(expiredPayload));
    expect(sessionSavedAt()).toBeNull();
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();

    localStorage.setItem(SESSION_KEY, JSON.stringify(expiredPayload));
    expect(await loadSession()).toBeNull();
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('restricts restored mimeType to the audio/* allowlist', async () => {
    expect(sanitizeAudioMimeType('audio/wav')).toBe('audio/wav');
    expect(sanitizeAudioMimeType('text/html')).toBe('audio/webm');
    expect(sanitizeAudioMimeType('image/svg+xml')).toBe('audio/webm');
    expect(sanitizeAudioMimeType('application/javascript')).toBe('audio/webm');

    const payload = {
      name: 'Mime Test',
      author: 'Tester',
      gender: 'male',
      description: '',
      savedAt: Date.now(),
      clips: {
        Normal: [
          {
            id: 'c1',
            action: 'Normal',
            base64: btoa('fake-audio'),
            mimeType: 'text/html',
            duration: 0.7,
            fileName: 'evil.html',
            isValid: true,
            validationErrors: [],
            validationWarnings: [],
          },
        ],
      },
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(payload));

    const loaded = await loadSession();
    expect(loaded).not.toBeNull();
    expect(loaded!.clips.Normal).toHaveLength(1);
    expect(loaded!.clips.Normal[0].blob.type).toBe('audio/webm');
    URL.revokeObjectURL(loaded!.clips.Normal[0].url);
  });

  it('validates persisted gender, duration, and isValid fields on load', async () => {
    const payload = {
      name: 'A'.repeat(80),
      author: 'Tester',
      gender: 'invalid-gender',
      description: 'B'.repeat(250),
      savedAt: Date.now(),
      clips: {
        Normal: [
          {
            id: 'tampered_dur',
            action: 'Normal',
            base64: btoa('audio-bytes'),
            mimeType: 'audio/wav',
            duration: -5,
            fileName: 'bad.wav',
            isValid: true,
            validationErrors: [],
            validationWarnings: [],
          },
          {
            id: 'tampered_valid',
            action: 'Normal',
            base64: btoa('audio-bytes'),
            mimeType: 'audio/wav',
            duration: 0.8,
            fileName: 'ok.wav',
            isValid: 'yes',
            validationErrors: [],
            validationWarnings: [],
          },
        ],
      },
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(payload));

    const loaded = await loadSession();
    expect(loaded).not.toBeNull();
    expect(loaded!.name).toHaveLength(50);
    expect(loaded!.description).toHaveLength(200);
    expect(loaded!.gender).toBe('male');

    const [badDurClip, badFlagClip] = loaded!.clips.Normal;
    expect(badDurClip.duration).toBe(0);
    expect(badDurClip.isValid).toBe(false);
    expect(badDurClip.validationErrors.length).toBeGreaterThan(0);

    expect(badFlagClip.isValid).toBe(false);
    expect(badFlagClip.validationErrors.length).toBeGreaterThan(0);

    for (const c of loaded!.clips.Normal) {
      URL.revokeObjectURL(c.url);
    }
  });
});
