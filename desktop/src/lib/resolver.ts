import type { InstalledVoicePack } from '@/types/manager';

export interface VoiceConflict {
  id: string;
  winner: string;
  reason: string;
}

export interface VoiceWarning {
  id: string;
  message: string;
}

export interface ResolvedVoiceConfig {
  enabledPacks: InstalledVoicePack[];
  mutedBasePacks: string[];
  conflicts: VoiceConflict[];
  warnings: VoiceWarning[];
}

/**
 * Deterministic single-source-of-truth resolver for enabled custom packs and
 * muted base packs. Always returns stable alphabetically sorted results with
 * explicit explanations for any conflicts or warnings.
 */
export function resolveVoiceConfig(
  packs: InstalledVoicePack[],
  mutedBasePacks: string[] = [],
): ResolvedVoiceConfig {
  const conflicts: VoiceConflict[] = [];
  const warnings: VoiceWarning[] = [];

  // Deduplicate custom packs by id (higher frequency wins; tie broken alphabetically by folderName).
  const byId = new Map<string, InstalledVoicePack>();
  const customEnabled = packs
    .filter((p) => p.isEnabled && !p.isBasePack)
    .sort((a, b) => a.id.localeCompare(b.id) || a.folderName.localeCompare(b.folderName));

  for (const pack of customEnabled) {
    const existing = byId.get(pack.id);
    if (!existing) {
      byId.set(pack.id, pack);
      continue;
    }
    const winner = pack.frequency > existing.frequency ? pack : existing;
    byId.set(pack.id, winner);
    conflicts.push({
      id: pack.id,
      winner: winner.name,
      reason: `Duplicate voice set ID "${pack.id}"; "${winner.name}" (weight ${winner.frequency}) overrides "${winner === pack ? existing.name : pack.name}".`,
    });
  }

  const mutedSet = new Set(mutedBasePacks);
  const resolvedMuted: string[] = [];
  for (const id of [...mutedSet].sort()) {
    const customWinner = byId.get(id);
    if (customWinner) {
      conflicts.push({
        id,
        winner: customWinner.name,
        reason: `Enabled custom pack "${customWinner.name}" shares ID "${id}" with a muted base pack; custom pack takes precedence.`,
      });
    } else {
      resolvedMuted.push(id);
    }
  }

  const enabledPacks = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  for (const pack of enabledPacks) {
    if (pack.frequency === 0) {
      warnings.push({
        id: pack.id,
        message: `"${pack.name}" is enabled with weight 0 and will not spawn.`,
      });
    }
    const totalClips = pack.clipCounts
      ? Object.values(pack.clipCounts).reduce((sum, n) => sum + n, 0)
      : -1;
    if (totalClips === 0) {
      warnings.push({
        id: pack.id,
        message: `"${pack.name}" has no detected audio clips.`,
      });
    }
  }

  return {
    enabledPacks,
    mutedBasePacks: resolvedMuted,
    conflicts,
    warnings,
  };
}
