import { useMemo, useState } from 'react';
import type { InstalledVoicePack } from '@/types/manager';
import { buildVoicePatch, computeSpawnDistribution } from '@/lib/patchBuilder';
import { resolveVoiceConfig } from '@/lib/resolver';
import { MEWTATOR_URL, openExternalUrl } from '@/lib/externalLinks';

interface VoiceRegistrationPanelProps {
  packs: InstalledVoicePack[];
  mutedBasePacks: string[];
  modRoot: string | null;
  patchDirty: boolean;
  gameRunning?: boolean;
  isRestoringVanilla?: boolean;
  onRegenerate: () => void;
  onRestoreVanilla?: () => void;
  onSetFrequency: (packId: string, freq: number) => void;
  onOpenSettings?: () => void;
}

export default function VoiceRegistrationPanel({
  packs,
  mutedBasePacks,
  modRoot,
  patchDirty,
  gameRunning = false,
  isRestoringVanilla = false,
  onRegenerate,
  onRestoreVanilla,
  onSetFrequency,
  onOpenSettings,
}: VoiceRegistrationPanelProps) {
  const [mewtatorOpenFailed, setMewtatorOpenFailed] = useState(false);
  const resolved = useMemo(() => resolveVoiceConfig(packs, mutedBasePacks), [packs, mutedBasePacks]);
  const enabledPacks = resolved.enabledPacks;
  const { patchContent, patchError } = useMemo(() => {
    try {
      return {
        patchContent: buildVoicePatch(packs, mutedBasePacks),
        patchError: null as string | null,
      };
    } catch (e) {
      return {
        patchContent: '',
        patchError: e instanceof Error ? e.message : String(e),
      };
    }
  }, [packs, mutedBasePacks]);
  const distribution = useMemo(() => computeSpawnDistribution(packs), [packs]);

  const handleOpenMewtator = async () => {
    const opened = await openExternalUrl(MEWTATOR_URL);
    setMewtatorOpenFailed(!opened);
  };

  if (!modRoot) {
    return (
      <div className="text-center py-12">
        <p className="text-mew-muted text-lg mb-2">No mod folder configured</p>
        <p className="text-mew-muted/60 text-sm mb-4">
          Set your Mewtator mods folder in Settings, or download Mewtator first.
        </p>
        <div className="flex items-center justify-center gap-2">
          {onOpenSettings && (
            <button
              onClick={onOpenSettings}
              className="px-4 py-2 text-sm bg-mew-accent text-white rounded hover:bg-mew-accent/80 transition-colors"
            >
              Open Settings
            </button>
          )}
          <button
            onClick={handleOpenMewtator}
            className="px-4 py-2 text-sm bg-mew-surface border border-mew-highlight/50 rounded hover:bg-mew-highlight/30 transition-colors"
          >
            Download Mewtator
          </button>
        </div>
        {mewtatorOpenFailed && (
          <p className="mt-3 text-xs text-amber-200">
            Couldn't open your browser. Download Mewtator here:{' '}
            <span className="selectable underline">{MEWTATOR_URL}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="flex-shrink-0">
      <div className="flex items-center justify-between gap-3 mb-6">
        <div>
          <h2 className="text-xl font-semibold">Voice Registration</h2>
          <p className="text-sm text-mew-muted mt-1">
            {enabledPacks.length} pack{enabledPacks.length !== 1 ? 's' : ''} enabled
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRestoreVanilla && (
            <button
              type="button"
              onClick={onRestoreVanilla}
              disabled={gameRunning || isRestoringVanilla}
              title={
                gameRunning
                  ? 'Close Mewgenics before restoring vanilla voices'
                  : 'Remove MewVoice entries from catgen.gon.patch, disable custom packs, and unmute base voices'
              }
              className="px-3 py-2 text-sm rounded bg-mew-surface border border-mew-highlight/50 text-mew-text hover:bg-mew-highlight/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isRestoringVanilla ? 'Restoring...' : 'Restore Vanilla Voices'}
            </button>
          )}
          <button
            onClick={onRegenerate}
            disabled={gameRunning || Boolean(patchError) || (!patchDirty && enabledPacks.length > 0)}
            title={gameRunning ? 'Close Mewgenics before updating the voice patch' : undefined}
            className={`px-4 py-2 text-sm rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${patchDirty && !patchError && !gameRunning
                ? 'bg-mew-accent text-white hover:bg-mew-accent/80'
                : 'bg-mew-surface border border-mew-highlight/50 text-mew-muted'
              }`}
          >
            {patchDirty ? 'Regenerate Voice Patch' : 'Patch Up to Date'}
          </button>
        </div>
      </div>

      {/* Dirty indicator */}
      {patchDirty && (
        <div className="mb-4 px-3 py-2 rounded bg-mew-accent/10 border border-mew-accent/30 text-sm text-mew-accent">
          You have unapplied changes. Click Regenerate Voice Patch to save them.
        </div>
      )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
      {/* Resolver conflicts & warnings */}
      {(resolved.conflicts.length > 0 || resolved.warnings.length > 0) && (
        <div className="mb-4 space-y-2">
          {resolved.conflicts.map((c, idx) => (
            <div key={`c-${idx}`} className="px-3 py-2 rounded bg-red-900/20 border border-red-700/40 text-xs text-red-200">
              Conflict: {c.reason}
            </div>
          ))}
          {resolved.warnings.map((w, idx) => (
            <div key={`w-${idx}`} className="px-3 py-2 rounded bg-amber-900/20 border border-amber-700/40 text-xs text-amber-200">
              Warning: {w.message}
            </div>
          ))}
        </div>
      )}

      {/* Spawn distribution table */}
      {enabledPacks.length > 0 ? (
        <div className="mb-6">
          <h3 className="text-sm font-medium text-mew-muted mb-3">Spawn Distribution</h3>
          <div className="space-y-1.5">
            {enabledPacks
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((pack) => {
                const pct = distribution.get(pack.id) ?? 0;
                return (
                  <div key={pack.id} className="flex items-center gap-3">
                    <span className="text-sm w-40 truncate" title={pack.name}>
                      {pack.name}
                    </span>
                    <div className="flex-1 h-4 bg-mew-bg rounded overflow-hidden">
                      <div
                        className="h-full bg-mew-accent/60 rounded transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-xs text-mew-muted w-10 text-right tabular-nums">
                      {pct.toFixed(1)}%
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={99}
                      value={pack.frequency}
                      onChange={(e) => onSetFrequency(pack.id, parseInt(e.target.value) || 0)}
                      className="w-12 px-1.5 py-0.5 text-xs text-center bg-mew-bg border border-mew-highlight/50 rounded tabular-nums"
                      title="Spawn weight"
                    />
                  </div>
                );
              })}
          </div>
        </div>
      ) : (
        <div className="mb-6 text-center py-8 border border-dashed border-mew-highlight/30 rounded-lg">
          <p className="text-mew-muted">No packs enabled</p>
          <p className="text-sm text-mew-muted/60 mt-1">
            Enable packs in the Installed Packs panel to register them.
          </p>
        </div>
      )}

      {/* Patch preview */}
      <div>
        <h3 className="text-sm font-medium text-mew-muted mb-2">
          Patch Preview
          <span className="text-xs text-mew-muted/60 ml-2">
            MewVoice/data/catgen.gon.patch
          </span>
        </h3>
        {patchError ? (
          <div className="px-3 py-2 rounded bg-red-900/20 border border-red-700/40 text-xs text-red-200">
            Unable to build voice patch: {patchError}
          </div>
        ) : (
          <pre className="selectable bg-mew-bg border border-mew-highlight/30 rounded-lg p-4 text-sm font-mono text-mew-sage overflow-x-auto">
            {patchContent}
          </pre>
        )}
      </div>

      {/* Write target info */}
      <p className="mt-3 text-xs text-mew-muted/60">
        Write target: {modRoot}/MewVoice/data/catgen.gon.patch
      </p>
      </div>
    </div>
  );
}
