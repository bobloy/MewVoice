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
});
