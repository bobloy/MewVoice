import { describe, it, expect } from 'vitest';
import { resolveVoiceConfig } from '@/lib/resolver';
import type { InstalledVoicePack } from '@/types/manager';

function pack(overrides: Partial<InstalledVoicePack> = {}): InstalledVoicePack {
  return {
    id: 'cat_a',
    name: 'Cat A',
    folderName: 'cat_a',
    gonFileName: 'cat_a.gon',
    author: '',
    gender: 'male',
    description: '',
    isEnabled: true,
    frequency: 1,
    isBasePack: false,
    installedAt: '',
    clipCounts: { Normal: 4 },
    ...overrides,
  };
}

describe('resolveVoiceConfig', () => {
  it('returns alphabetically sorted deterministic output', () => {
    const res = resolveVoiceConfig([pack({ id: 'z' }), pack({ id: 'a' })], ['male9', 'male1']);
    expect(res.enabledPacks.map((p) => p.id)).toEqual(['a', 'z']);
    expect(res.mutedBasePacks).toEqual(['male1', 'male9']);
    expect(res.conflicts).toEqual([]);
  });

  it('resolves conflict when enabled custom pack shares ID with muted base pack', () => {
    const res = resolveVoiceConfig([pack({ id: 'male1', name: 'Custom Male1' })], ['male1', 'male2']);
    expect(res.enabledPacks.map((p) => p.id)).toEqual(['male1']);
    expect(res.mutedBasePacks).toEqual(['male2']);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].reason).toContain('Custom Male1');
  });

  it('reports duplicate pack ID conflicts and picks higher frequency', () => {
    const res = resolveVoiceConfig([
      pack({ id: 'dup', name: 'Low', folderName: 'f1', frequency: 1 }),
      pack({ id: 'dup', name: 'High', folderName: 'f2', frequency: 5 }),
    ]);
    expect(res.enabledPacks).toHaveLength(1);
    expect(res.enabledPacks[0].name).toBe('High');
    expect(res.conflicts).toHaveLength(1);
  });

  it('warns on zero weight and zero detected clips', () => {
    const res = resolveVoiceConfig([pack({ id: 'quiet', frequency: 0, clipCounts: {} })]);
    expect(res.warnings).toHaveLength(2);
  });
});
