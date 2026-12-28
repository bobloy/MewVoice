import { VOICE_ACTIONS, type VoiceAction } from '@/types/voicepack';

export interface PreviewClipChoice {
  action: VoiceAction;
  index: number;
}

/**
 * Pick a random (action, index) pair from a pack's clipCounts so each preview
 * hits a stable, cacheable per-clip Worker endpoint without repeating the same
 * clip back-to-back when more than one candidate exists.
 */
export function pickRandomPreviewClip(
  clipCounts: Partial<Record<VoiceAction, number>>,
  actionFilter?: VoiceAction,
  previous?: PreviewClipChoice | null,
  rand: () => number = Math.random,
): PreviewClipChoice | null {
  const actions = actionFilter ? [actionFilter] : VOICE_ACTIONS;
  const candidates: PreviewClipChoice[] = [];

  for (const action of actions) {
    const rawCount = clipCounts[action];
    const count =
      typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
        ? Math.floor(rawCount)
        : 0;
    for (let index = 0; index < count; index++) {
      candidates.push({ action, index });
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const pool = previous
    ? candidates.filter((c) => c.action !== previous.action || c.index !== previous.index)
    : candidates;
  const effectivePool = pool.length > 0 ? pool : candidates;
  const rawIdx = Math.floor(rand() * effectivePool.length);
  const clampedIdx = Math.max(0, Math.min(effectivePool.length - 1, rawIdx));
  return effectivePool[clampedIdx];
}
