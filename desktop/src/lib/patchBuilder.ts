import type { InstalledVoicePack } from '@/types/manager';
import { resolveVoiceConfig } from '@/lib/resolver';

export const MANAGED_BEGIN = '// BEGIN MEWVOICE MANAGED';
export const MANAGED_END = '// END MEWVOICE MANAGED';

/**
 * Build a merged catgen.gon.patch from enabled voice packs and muted base packs.
 *
 * Uses voice_sets.append semantics — the game engine merges this
 * into the base catgen.gon at load time via Mewtator's modpath system.
 */
export function buildVoicePatch(
  packs: InstalledVoicePack[],
  mutedBasePacks: string[] = [],
): string {
  const { enabledPacks, mutedBasePacks: resolvedMuted } = resolveVoiceConfig(packs, mutedBasePacks);

  if (enabledPacks.length === 0 && resolvedMuted.length === 0) {
    return 'voice_sets.append {\n}\n';
  }

  // GON format requires identifiers to be plain alphanumeric tokens (no whitespace, braces, or quotes).
  const GON_INVALID = /[\s"'{}[\]]/;
  for (const p of enabledPacks) {
    if (GON_INVALID.test(p.id)) {
      throw new Error(`Pack ID "${p.id}" contains characters that are invalid in GON format (no spaces, quotes, or brackets allowed).`);
    }
  }

  const lines: string[] = [];

  for (const id of resolvedMuted) {
    lines.push(`    ${id} 0`);
  }

  for (const p of enabledPacks) {
    lines.push(`    ${p.id} ${p.frequency}`);
  }

  return `voice_sets.append {\n${lines.join('\n')}\n}\n`;
}

/**
 * Merge a MewVoice-managed patch block into any existing catgen.gon.patch
 * content without destroying unrelated edits made outside the managed markers.
 */
export function mergeVoicePatch(
  existingContent: string | null | undefined,
  managedPatch: string,
): string {
  const trimmedBody = managedPatch.trimEnd();
  const wrapped = `${MANAGED_BEGIN}\n${trimmedBody}\n${MANAGED_END}\n`;

  if (!existingContent || !existingContent.trim()) {
    return wrapped;
  }

  const normalized = existingContent.replace(/\r\n/g, '\n');
  const beginIdx = normalized.indexOf(MANAGED_BEGIN);
  const endIdx = normalized.indexOf(MANAGED_END);

  if (beginIdx !== -1 && endIdx !== -1 && endIdx > beginIdx) {
    const before = normalized.slice(0, beginIdx);
    const afterStart = endIdx + MANAGED_END.length;
    const after = normalized.slice(afterStart).replace(/^\n/, '');
    return `${before}${wrapped}${after}`;
  }

  // Legacy unmarked patch written purely by an older MewVoice version
  const isLegacyMewVoiceOnly = /^voice_sets\.append\s*\{[\s\S]*\}\s*$/.test(normalized.trim());
  if (isLegacyMewVoiceOnly) {
    return wrapped;
  }

  // Preserve unrelated manual/other-mod entries above our managed section.
  return `${normalized.trimEnd()}\n\n${wrapped}`;
}

/**
 * Compute spawn probability percentages for each enabled pack.
 * Returns a Map of pack ID → percentage (0-100).
 */
export function computeSpawnDistribution(
  packs: InstalledVoicePack[],
): Map<string, number> {
  const enabled = packs.filter((p) => p.isEnabled);
  const totalFreq = enabled.reduce((sum, p) => sum + p.frequency, 0);
  const dist = new Map<string, number>();

  if (totalFreq === 0) return dist;

  for (const p of enabled) {
    dist.set(p.id, (p.frequency / totalFreq) * 100);
  }

  return dist;
}

/**
 * Simple hash of patch content for dirty detection.
 */
export async function hashPatchContent(content: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(content);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}
