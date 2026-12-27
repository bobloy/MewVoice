import { describe, it, expect } from 'vitest';
import { CURRENT_SCHEMA_VERSION, migrateAppState } from '@/types/manager';

describe('migrateAppState', () => {
  it('migrates legacy v1 state without losing packs or modRoot', () => {
    const v1 = {
      packs: [],
      mewtatorModRoot: 'C:\\Mewtator\\mods',
      autoSync: true,
      lastPatchHash: 'abc',
    };
    const migrated = migrateAppState(v1);
    expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrated.mewtatorModRoot).toBe('C:\\Mewtator\\mods');
    expect(migrated.autoSync).toBe(true);
    expect(migrated.mutedBasePacks).toEqual([]);
    expect(migrated.profiles).toEqual([]);
    expect(migrated.activeProfileId).toBeNull();
  });

  it('preserves v2 profiles and activeProfileId', () => {
    const profile = {
      id: 'p1',
      name: 'Chill',
      enabledPackIds: ['cat1'],
      frequencies: { cat1: 3 },
      mutedBasePacks: ['male1'],
      updatedAt: '2026-12-21T00:00:00.000Z',
    };
    const migrated = migrateAppState({ profiles: [profile], activeProfileId: 'p1' });
    expect(migrated.profiles).toEqual([profile]);
    expect(migrated.activeProfileId).toBe('p1');
  });

  it('sanitizes malformed packs, frequencies, mutedBasePacks, and profiles', () => {
    const malicious = JSON.parse(
      JSON.stringify({
        packs: [
          null,
          'not-an-object',
          { id: 'bad id', folderName: 'bad id' },
          { id: 'cat_ok', folderName: '../evil' },
          {
            id: 'cat_valid',
            folderName: 'cat_valid',
            name: 'Valid Cat',
            frequency: 999999.9,
            gender: 'other',
            clipCounts: { Normal: 2, bad: -1, floatVal: 1.5 },
          },
          {
            id: 'cat_nan',
            folderName: 'cat_nan',
            frequency: 'not-a-number',
          },
        ],
        mutedBasePacks: ['male1', 'male1 0\n}\nevil {', 42, 'male1'],
        profiles: [
          null,
          { id: '', name: 'No ID' },
          {
            id: 'p_clean',
            name: 'Clean',
            enabledPackIds: ['cat_valid', 'bad id'],
            frequencies: {
              cat_valid: 5.9,
              bad_nan: null,
              constructor: 99,
            },
            mutedBasePacks: ['male2', 'bad muted'],
            updatedAt: 123,
          },
        ],
        activeProfileId: 'missing_profile',
      }),
    );
    // Explicitly test __proto__ key parsed from raw JSON
    const withProto = JSON.parse(
      '{"profiles":[{"id":"p2","name":"Proto","enabledPackIds":[],"frequencies":{"__proto__":7,"cat_valid":4},"mutedBasePacks":[]}],"activeProfileId":"p2"}',
    );

    const migrated = migrateAppState(malicious);
    expect(migrated.packs).toHaveLength(2);
    expect(migrated.packs[0]).toMatchObject({
      id: 'cat_valid',
      folderName: 'cat_valid',
      gonFileName: 'cat_valid.gon',
      gender: 'male',
      frequency: 9999,
      clipCounts: { Normal: 2 },
    });
    expect(migrated.packs[1]).toMatchObject({
      id: 'cat_nan',
      frequency: 1,
    });
    expect(migrated.mutedBasePacks).toEqual(['male1']);
    expect(migrated.profiles).toEqual([
      {
        id: 'p_clean',
        name: 'Clean',
        enabledPackIds: ['cat_valid'],
        frequencies: { cat_valid: 5 },
        mutedBasePacks: ['male2'],
        updatedAt: '',
      },
    ]);
    expect(migrated.activeProfileId).toBeNull();

    const migratedProto = migrateAppState(withProto);
    expect(migratedProto.profiles).toHaveLength(1);
    expect(Object.hasOwn(migratedProto.profiles[0].frequencies, '__proto__')).toBe(false);
    expect(migratedProto.profiles[0].frequencies).toEqual({ cat_valid: 4 });
    expect(migratedProto.activeProfileId).toBe('p2');
  });
});
