import { describe, it, expect } from 'vitest';
import { analyzeVoicePack } from '@/lib/packDoctor';
import { VOICE_ACTIONS, CORE_ACTIONS, ACTION_RECOMMENDED_CLIPS, VoiceAction, VoicePack, AudioClip } from '@/types/voicepack';

function makeClip(action: VoiceAction, duration = 0.5, isValid = true): AudioClip {
  return {
    id: `${action}_${Math.random()}`,
    action,
    blob: new Blob([new Uint8Array(100)], { type: 'audio/wav' }),
    url: 'blob:test',
    duration,
    fileName: `${action}.wav`,
    isValid,
    validationErrors: isValid ? [] : ['Bad clip'],
    validationWarnings: [],
  };
}

function emptyPack(): VoicePack {
  const clips = Object.fromEntries(VOICE_ACTIONS.map((a) => [a, []])) as unknown as Record<VoiceAction, AudioClip[]>;
  return { name: 'My Cat', author: 'Me', gender: 'male', description: '', clips };
}

describe('analyzeVoicePack', () => {
  it('blocks when name or core actions are missing or a clip is invalid', () => {
    const p = emptyPack();
    p.name = '';
    const r = analyzeVoicePack(p);
    expect(r.status).toBe('blocked');
    expect(r.issues.some((i) => i.severity === 'error')).toBe(true);

    p.name = 'Ok';
    for (const a of CORE_ACTIONS) p.clips[a] = [makeClip(a, 0.5, true)];
    p.clips.Normal.push(makeClip('Normal', 0.5, false));
    expect(analyzeVoicePack(p).status).toBe('blocked');
  });

  it('warns when below recommended counts or Sing fallback Normal[0] is long', () => {
    const p = emptyPack();
    for (const a of CORE_ACTIONS) p.clips[a] = [makeClip(a, 1.5, true)];
    const r = analyzeVoicePack(p);
    expect(r.status).toBe('warnings');
    expect(r.issues.some((i) => i.message.includes('Sing fallback'))).toBe(true);
  });

  it('reports ready when all actions meet recommended counts with valid clips', () => {
    const p = emptyPack();
    for (const a of VOICE_ACTIONS) {
      const rec = ACTION_RECOMMENDED_CLIPS[a].recommended;
      p.clips[a] = Array.from({ length: rec }, () => makeClip(a, 0.5, true));
    }
    const r = analyzeVoicePack(p);
    expect(r.status).toBe('ready');
    expect(r.issues).toEqual([]);
  });
});
