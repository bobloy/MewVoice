import { useMemo } from 'react';
import type { InstalledVoicePack } from '@/types/manager';
import type { CommunityPackMeta } from '@/types/library';
import {
  createDemoVoiceSource,
  createInstalledPackVoiceSource,
  createRemoteCommunityVoiceSource,
  type PlaygroundVoiceSource,
} from '@/lib/playground/desktopVoiceSources';
import { CatPlayground } from '@/components/playground/CatPlayground';

export type DesktopPlaygroundSelection =
  | { kind: 'demo' }
  | { kind: 'installed'; packId: string }
  | { kind: 'community'; pack: CommunityPackMeta };

interface PlaygroundPanelProps {
  packs: InstalledVoicePack[];
  modRoot: string | null;
  selection: DesktopPlaygroundSelection;
  onSelect: (selection: DesktopPlaygroundSelection) => void;
  onOpenSettings: () => void;
  onOpenLibrary: () => void;
}

export default function PlaygroundPanel({
  packs,
  modRoot,
  selection,
  onSelect,
  onOpenSettings,
  onOpenLibrary,
}: PlaygroundPanelProps) {
  const customPacks = useMemo(() => packs.filter((p) => !p.isBasePack), [packs]);

  const activeSource: PlaygroundVoiceSource = useMemo(() => {
    if (selection.kind === 'community') {
      return createRemoteCommunityVoiceSource(selection.pack);
    }
    if (selection.kind === 'installed' && modRoot) {
      const found = customPacks.find((p) => p.id === selection.packId);
      if (found) {
        return createInstalledPackVoiceSource(modRoot, found);
      }
    }
    return createDemoVoiceSource();
  }, [customPacks, modRoot, selection]);

  const selectValue =
    selection.kind === 'community'
      ? `community:${selection.pack.id}`
      : selection.kind === 'installed' && modRoot && customPacks.some((p) => p.id === selection.packId)
        ? `installed:${selection.packId}`
        : 'demo';

  const handleSelectChange = (value: string) => {
    if (value === 'demo') {
      onSelect({ kind: 'demo' });
      return;
    }
    if (value.startsWith('installed:')) {
      onSelect({ kind: 'installed', packId: value.slice('installed:'.length) });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Cat Playground</h2>
          <p className="text-sm text-mew-muted mt-1">
            Audition installed or community voice packs on stage, test pitch shifts, and hear cats sing.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Choose voice pack to test"
            value={selectValue}
            onChange={(e) => handleSelectChange(e.target.value)}
            className="rounded-lg bg-mew-surface border border-mew-highlight/40 px-3 py-1.5 text-sm text-mew-text focus:outline-none focus:border-mew-accent max-w-[280px]"
          >
            <option value="demo">Demo Cat (Built-in Synth)</option>
            {selection.kind === 'community' && (
              <option value={`community:${selection.pack.id}`}>
                Community: {selection.pack.name}
              </option>
            )}
            {modRoot && customPacks.length > 0 && (
              <optgroup label="Installed Packs">
                {customPacks.map((pack) => (
                  <option key={pack.id} value={`installed:${pack.id}`}>
                    {pack.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <button
            type="button"
            onClick={onOpenLibrary}
            className="px-3 py-1.5 text-xs rounded-lg border border-mew-highlight/50 text-mew-muted hover:text-mew-text hover:bg-mew-highlight/20 transition-colors"
          >
            Browse Library
          </button>
        </div>
      </div>

      {!modRoot && selection.kind !== 'community' && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="text-amber-200">
            Configure your Mewtator mod folder in Settings to audition installed local packs here. You can test the Demo Cat or any Community Library pack right now.
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-2.5 py-1 rounded bg-mew-accent text-white hover:bg-mew-accent/80 transition-colors flex-shrink-0"
          >
            Open Settings
          </button>
        </div>
      )}

      <CatPlayground source={activeSource} />
    </div>
  );
}
