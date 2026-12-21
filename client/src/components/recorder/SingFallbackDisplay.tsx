import { AudioClip, VoiceAction } from '@/types/voicepack';

/**
 * Shows which Normal clips will be used as sing fallback, ranked by suitability.
 *
 * Selection logic: shorter Normal clips are better for singing because the game
 * repeats them rapidly at different pitches. We rank by duration (ascending) and
 * highlight the first Normal clip since that's what the GON fallback actually uses.
 */
export function SingFallbackDisplay({
  normalClips,
  onCopyToSing,
}: {
  normalClips: AudioClip[];
  onCopyToSing: (clipId: string, toAction: VoiceAction, fromAction?: VoiceAction) => void;
}) {
  const ranked = [...normalClips]
    .map((clip, originalIndex) => ({ clip, originalIndex }))
    .sort((a, b) => a.clip.duration - b.clip.duration);

  const fallbackClipId = normalClips[0]?.id;

  return (
    <div className="mb-4 rounded-lg border border-amber-700/30 bg-amber-900/10 p-3">
      <p className="text-xs text-amber-400 font-medium mb-2">
        No sing clips uploaded — the game will repeat your first Normal clip at
        varying pitches to emulate singing. Shorter clips work best.
      </p>
      <div className="space-y-1.5">
        {ranked.map(({ clip, originalIndex }) => {
          const isFallback = clip.id === fallbackClipId;
          const isShort = clip.duration <= 1.0;
          return (
            <div
              key={clip.id}
              className={`flex items-center gap-2 p-1.5 rounded text-xs ${
                isFallback
                  ? 'bg-amber-900/30 border border-amber-700/40'
                  : 'bg-mew-bg/30'
              }`}
            >
              <span className="text-mew-muted w-10 flex-shrink-0">
                N#{originalIndex + 1}
              </span>
              <audio src={clip.url} controls className="h-7 flex-1" />
              <span className={`flex-shrink-0 ${isShort ? 'text-green-400' : 'text-mew-muted'}`}>
                {clip.duration.toFixed(1)}s
              </span>
              {isFallback && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-800/50 text-amber-300 flex-shrink-0">
                  active fallback
                </span>
              )}
              {isShort && !isFallback && (
                <span className="text-[10px] text-green-400/70 flex-shrink-0">
                  good fit
                </span>
              )}
              <button
                onClick={() => onCopyToSing(clip.id, 'Sing', 'Normal')}
                className="text-mew-accent hover:text-mew-accent/80 text-[10px] px-1.5 py-0.5 rounded bg-mew-accent/10 hover:bg-mew-accent/20 transition-colors flex-shrink-0"
                title="Copy this clip to Sing"
              >
                Copy to Sing
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
