import type { InstalledVoicePack } from '@/types/manager';
import { MAX_VOICE_FREQUENCY, SAFE_VOICE_ID_PATTERN } from '@/types/manager';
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

  for (const id of resolvedMuted) {
    if (!SAFE_VOICE_ID_PATTERN.test(id)) {
      throw new Error(
        `Muted base pack ID "${id}" is invalid in GON format (must match ^[A-Za-z0-9_-]{1,64}$).`,
      );
    }
  }

  for (const p of enabledPacks) {
    if (!SAFE_VOICE_ID_PATTERN.test(p.id)) {
      throw new Error(
        `Pack ID "${p.id}" is invalid in GON format (must match ^[A-Za-z0-9_-]{1,64}$).`,
      );
    }
    if (
      !Number.isInteger(p.frequency) ||
      p.frequency < 0 ||
      p.frequency > MAX_VOICE_FREQUENCY
    ) {
      throw new Error(
        `Pack "${p.id}" has invalid frequency "${String(p.frequency)}" (expected an integer between 0 and ${MAX_VOICE_FREQUENCY}).`,
      );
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
  const normalizedManaged = managedPatch.replace(/\r\n/g, '\n');
  if (
    normalizedManaged.includes(MANAGED_BEGIN) ||
    normalizedManaged.includes(MANAGED_END)
  ) {
    throw new Error('Managed patch content must not contain MewVoice marker lines.');
  }

  const trimmedBody = normalizedManaged.trimEnd();
  const wrapped = `${MANAGED_BEGIN}\n${trimmedBody}\n${MANAGED_END}\n`;

  if (!existingContent || !existingContent.trim()) {
    return wrapped;
  }

  const normalized = existingContent.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const beginLineIdx = lines.indexOf(MANAGED_BEGIN);
  const endLineIdx =
    beginLineIdx !== -1 ? lines.indexOf(MANAGED_END, beginLineIdx + 1) : -1;

  if (beginLineIdx !== -1 && endLineIdx !== -1) {
    const beforeLines = lines.slice(0, beginLineIdx);
    const afterLines = lines.slice(endLineIdx + 1);
    const before = beforeLines.length > 0 ? `${beforeLines.join('\n')}\n` : '';
    const after = afterLines.join('\n');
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
 * Strip only MewVoice's managed block (or a legacy unmarked MewVoice-only patch)
 * from an existing catgen.gon.patch. Returns null if nothing remains (file can be
 * removed cleanly), or the preserved non-MewVoice content otherwise.
 */
export function stripManagedVoicePatch(
  existingContent: string | null | undefined,
): string | null {
  if (!existingContent || !existingContent.trim()) {
    return null;
  }

  const normalized = existingContent.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const beginLineIdx = lines.indexOf(MANAGED_BEGIN);
  const endLineIdx =
    beginLineIdx !== -1 ? lines.indexOf(MANAGED_END, beginLineIdx + 1) : -1;

  if (beginLineIdx !== -1 && endLineIdx !== -1) {
    const beforeClean = lines.slice(0, beginLineIdx).join('\n').replace(/\n+$/, '');
    const afterClean = lines
      .slice(endLineIdx + 1)
      .join('\n')
      .replace(/^\n+/, '')
      .replace(/\n+$/, '');
    const hasBefore = beforeClean.trim().length > 0;
    const hasAfter = afterClean.trim().length > 0;

    if (!hasBefore && !hasAfter) return null;
    if (hasBefore && !hasAfter) return `${beforeClean}\n`;
    if (!hasBefore && hasAfter) return `${afterClean}\n`;
    return `${beforeClean}\n\n${afterClean}\n`;
  }

  // Legacy unmarked MewVoice-only patch: a single voice_sets.append { ... } block
  // with no nested or sibling blocks.
  const trimmed = normalized.trim();
  const legacyMatch = /^voice_sets\.append\s*\{([^{}]*)\}$/.test(trimmed);
  if (legacyMatch) {
    return null;
  }

  return normalized;
}

/**
 * Compute spawn probability percentages for each enabled pack.
 * Returns a Map of pack ID → percentage (0-100).
 */
export function computeSpawnDistribution(
  packs: InstalledVoicePack[],
): Map<string, number> {
  const enabled = packs.filter((p) => p.isEnabled);
  const totalFreq = enabled.reduce(
    (sum, p) => sum + (Number.isFinite(p.frequency) && p.frequency > 0 ? p.frequency : 0),
    0,
  );
  const dist = new Map<string, number>();

  if (totalFreq === 0) return dist;

  for (const p of enabled) {
    const freq = Number.isFinite(p.frequency) && p.frequency > 0 ? p.frequency : 0;
    dist.set(p.id, (freq / totalFreq) * 100);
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
