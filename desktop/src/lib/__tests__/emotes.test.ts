import { describe, it, expect } from 'vitest';
import {
  EMOTE_MANIFEST_SCHEMA,
  MEWVOICE_EMOTES,
  parseChatEmoteCommand,
  buildEmotePackInputs,
} from '@/lib/emotes';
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

describe('emotes contract', () => {
  it('defines all 9 canonical MewVoice emotes matching voice actions', () => {
    expect(EMOTE_MANIFEST_SCHEMA).toBe('mewvoice.emotes.v1');
    expect(MEWVOICE_EMOTES).toHaveLength(9);

    expect(parseChatEmoteCommand('/meow')?.action).toBe('Normal');
    expect(parseChatEmoteCommand('/PURR')?.action).toBe('Purr');
    expect(parseChatEmoteCommand('  /hiss there')?.action).toBe('Hiss');
    expect(parseChatEmoteCommand('/happy')?.action).toBe('Happy');
    expect(parseChatEmoteCommand('/angry')?.action).toBe('Angry');
    expect(parseChatEmoteCommand('/sad')?.action).toBe('Sad');
    expect(parseChatEmoteCommand('/hit')?.action).toBe('Hit');
    expect(parseChatEmoteCommand('/ouch')?.action).toBe('Hit');
    expect(parseChatEmoteCommand('/sing')?.action).toBe('Sing');
    expect(parseChatEmoteCommand('/rip')?.action).toBe('Death');
    expect(parseChatEmoteCommand('/death')?.action).toBe('Death');

    expect(parseChatEmoteCommand('hello world')).toBeNull();
    expect(parseChatEmoteCommand('/unknown')).toBeNull();
    expect(parseChatEmoteCommand('/')).toBeNull();
  });

  it('buildEmotePackInputs filters out disabled, base, and zero-weight packs', () => {
    const inputs = buildEmotePackInputs([
      pack({ id: 'enabled_cat', name: 'Enabled', frequency: 2 }),
      pack({ id: 'disabled_cat', isEnabled: false, frequency: 2 }),
      pack({ id: 'zero_cat', frequency: 0 }),
      pack({ id: 'base_cat', isBasePack: true, frequency: 1 }),
    ]);

    expect(inputs).toEqual([
      { id: 'enabled_cat', name: 'Enabled', gender: 'male', frequency: 2 },
    ]);
  });
});
