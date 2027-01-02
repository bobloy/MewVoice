import { describe, it, expect } from 'vitest';
import {
  buildVoicePatch,
  mergeVoicePatch,
  stripManagedVoicePatch,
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

  it('rejects pack IDs with invalid GON characters or length', () => {
    for (const badId of ['bad id', 'bad{id}', 'bad\nid', 'bad.id', '', 'a'.repeat(65)]) {
      expect(() => buildVoicePatch([pack({ id: badId })])).toThrow(/invalid in GON/i);
    }
    expect(buildVoicePatch([pack({ id: 'a'.repeat(64), frequency: 0 })])).toContain('a'.repeat(64));
  });

  it('rejects invalid mutedBasePacks IDs to prevent GON injection', () => {
    for (const badMuted of ['male1 0\n}\nevil {', 'bad id', 'male.1', '', 'm'.repeat(65)]) {
      expect(() => buildVoicePatch([], [badMuted])).toThrow(/invalid in GON/i);
    }
  });

  it('rejects non-integer, negative, non-finite, or out-of-range frequencies', () => {
    for (const badFreq of [-1, 1.5, NaN, Infinity, -Infinity, 10000]) {
      expect(() => buildVoicePatch([pack({ id: 'cat_a', frequency: badFreq })])).toThrow(
        /invalid frequency/i,
      );
    }
    expect(buildVoicePatch([pack({ id: 'cat_a', frequency: 0 })])).toContain('cat_a 0');
    expect(buildVoicePatch([pack({ id: 'cat_a', frequency: 9999 })])).toContain('cat_a 9999');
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

  it('mergeVoicePatch anchors markers to full lines and rejects markers in managed content', () => {
    const managed = 'voice_sets.append {\n    cat_a 1\n}\n';
    expect(() => mergeVoicePatch(null, `${MANAGED_BEGIN}\n${managed}`)).toThrow(/marker/i);
    expect(() => mergeVoicePatch(null, `${managed}\n${MANAGED_END}`)).toThrow(/marker/i);

    const inlineComment = `// note mentioning ${MANAGED_BEGIN} and ${MANAGED_END}\ncustom_key 1\n`;
    const merged = mergeVoicePatch(inlineComment, managed);
    expect(merged).toContain(inlineComment.trimEnd());
    expect(merged).toContain(`${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}\n`);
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

  it('stripManagedVoicePatch cleans managed and legacy blocks while preserving custom edits', () => {
    expect(stripManagedVoicePatch(null)).toBeNull();
    expect(stripManagedVoicePatch('')).toBeNull();

    const managedOnly = `${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}\n`;
    expect(stripManagedVoicePatch(managedOnly)).toBeNull();

    const legacyOnly = 'voice_sets.append {\n    old_cat 2\n}\n';
    expect(stripManagedVoicePatch(legacyOnly)).toBeNull();

    const mixed = `// custom mod\ncustom_flag true\n\n${MANAGED_BEGIN}\nvoice_sets.append {\n    cat_a 1\n}\n${MANAGED_END}\n// footer\n`;
    expect(stripManagedVoicePatch(mixed)).toBe('// custom mod\ncustom_flag true\n\n// footer\n');

    const unrelatedMulti = 'voice_sets.append {\n    manual 1\n}\nother_block {\n    k 1\n}\n';
    expect(stripManagedVoicePatch(unrelatedMulti)).toBe(unrelatedMulti);
  });
});
