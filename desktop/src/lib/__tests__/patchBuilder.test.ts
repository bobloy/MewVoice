import { describe, it, expect } from 'vitest';
import {
  buildVoicePatch,
  mergeVoicePatch,
  computeSpawnDistribution,
  MANAGED_BEGIN,
  MANAGED_END,
} from '@/lib/patchBuilder';
import type { InstalledVoicePack } from '@/types/manager';

function pack(overrides: Partial<InstalledVoicePack> = {}): InstalledVoicePack {
  return {
    id: 'cat_a',
    name: 'Cat A',
    folderName: 'cat_a',
    gonFileName: 'cat_a.gon',
    author: 'Author',
    gender: 'male',
    description: '',
    isEnabled: true,
    frequency: 1,
    isBasePack: false,
    installedAt: '',
    ...overrides,
  };
}

describe('patchBuilder', () => {
  it('builds deterministic sorted voice_sets.append block', () => {
    const out = buildVoicePatch(
      [pack({ id: 'zeta', frequency: 2 }), pack({ id: 'alpha', frequency: 3 })],
      ['male2', 'male1'],
    );
    expect(out).toBe('voice_sets.append {\n    male1 0\n    male2 0\n    alpha 3\n    zeta 2\n}\n');
  });

  it('rejects pack IDs with invalid GON characters', () => {
    expect(() => buildVoicePatch([pack({ id: 'bad id' })])).toThrow(/invalid in GON/i);
  });

  it('computes spawn distribution percentages', () => {
    const dist = computeSpawnDistribution([
      pack({ id: 'a', frequency: 1 }),
      pack({ id: 'b', frequency: 3 }),
      pack({ id: 'c', isEnabled: false, frequency: 10 }),
    ]);
    expect(dist.get('a')).toBeCloseTo(25, 5);
    expect(dist.get('b')).toBeCloseTo(75, 5);
    expect(dist.has('c')).toBe(false);
  });

  it('mergeVoicePatch wraps fresh content and replaces only managed block when markers exist', () => {
    const managed = 'voice_sets.append {\n    cat_a 1\n}\n';
    const fresh = mergeVoicePatch(null, managed);
    expect(fresh).toBe(`${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}\n`);

    const existing = `// other mod header\nother_key 42\n${MANAGED_BEGIN}\nvoice_sets.append {\n    old 1\n}\n${MANAGED_END}\n// trailing note\n`;
    const merged = mergeVoicePatch(existing, managed);
    expect(merged).toContain('// other mod header\nother_key 42\n');
    expect(merged).toContain('cat_a 1');
    expect(merged).not.toContain('old 1');
    expect(merged).toContain('// trailing note\n');
  });

  it('mergeVoicePatch upgrades legacy unmarked patch and preserves unrelated content', () => {
    const managed = 'voice_sets.append {\n    cat_a 1\n}\n';
    const legacy = 'voice_sets.append {\n    old_cat 2\n}\n';
    expect(mergeVoicePatch(legacy, managed)).toBe(`${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}\n`);

    const mixed = 'custom_setting true\nvoice_sets.append {\n    manual_mod 1\n}\n';
    const merged = mergeVoicePatch(mixed, managed);
    expect(merged).toContain('custom_setting true');
    expect(merged).toContain('manual_mod 1');
    expect(merged).toContain(`${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}`);
  });
});
