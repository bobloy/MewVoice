import type { EmotePackInput } from '@/lib/commands';
import type { InstalledVoicePack } from '@/types/manager';

export const EMOTE_MANIFEST_SCHEMA = 'mewvoice.emotes.v1';

export interface EmoteDefinition {
  token: string;
  action: 'Normal' | 'Purr' | 'Hiss' | 'Happy' | 'Angry' | 'Sad' | 'Hit' | 'Sing' | 'Death';
  fallback: 'Normal';
  label: string;
  aliases: readonly string[];
}

export const MEWVOICE_EMOTES: readonly EmoteDefinition[] = [
  { token: 'meow', action: 'Normal', fallback: 'Normal', label: 'Meow', aliases: [] },
  { token: 'purr', action: 'Purr', fallback: 'Normal', label: 'Purr', aliases: [] },
  { token: 'hiss', action: 'Hiss', fallback: 'Normal', label: 'Hiss', aliases: [] },
  { token: 'happy', action: 'Happy', fallback: 'Normal', label: 'Happy', aliases: [] },
  { token: 'angry', action: 'Angry', fallback: 'Normal', label: 'Angry', aliases: [] },
  { token: 'sad', action: 'Sad', fallback: 'Normal', label: 'Sad', aliases: [] },
  { token: 'hit', action: 'Hit', fallback: 'Normal', label: 'Ouch', aliases: ['ouch'] },
  { token: 'sing', action: 'Sing', fallback: 'Normal', label: 'Sing', aliases: [] },
  { token: 'rip', action: 'Death', fallback: 'Normal', label: 'RIP', aliases: ['death'] },
] as const;

const TOKEN_LOOKUP = new Map<string, EmoteDefinition>();
for (const def of MEWVOICE_EMOTES) {
  TOKEN_LOOKUP.set(def.token, def);
  for (const alias of def.aliases) {
    TOKEN_LOOKUP.set(alias, def);
  }
}

/**
 * Parse a chat message starting with a slash emote (e.g. "/meow", "/purr", "/ouch").
 * Returns the canonical emote definition or null if the message is not a MewVoice emote.
 */
export function parseChatEmoteCommand(message: string): EmoteDefinition | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith('/')) return null;
  const firstWord = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!firstWord) return null;
  return TOKEN_LOOKUP.get(firstWord) ?? null;
}

/**
 * Build deterministic emote manifest pack inputs from enabled custom packs.
 */
export function buildEmotePackInputs(packs: InstalledVoicePack[]): EmotePackInput[] {
  return packs
    .filter((p) => !p.isBasePack && p.isEnabled && p.frequency > 0)
    .map((p) => ({
      id: p.id,
      name: p.name,
      gender: p.gender,
      frequency: p.frequency,
    }));
}
