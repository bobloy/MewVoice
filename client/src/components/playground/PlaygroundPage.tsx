import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { VoicePack, VoicePackMeta } from '@/types/voicepack';
import { listVoicePacks } from '@/lib/api';
import { hasSession, loadSession } from '@/lib/sessionCache';
import {
  createBuilderVoiceSource,
  createCommunityVoiceSource,
  createDemoVoiceSource,
  type PlaygroundVoiceSource,
} from '@/lib/playground/voiceSources';
import { CatPlayground } from './CatPlayground';

type SourceMode = 'demo' | 'draft' | 'community';

function revokePackUrls(pack: VoicePack | null): void {
  if (!pack) return;
  for (const clips of Object.values(pack.clips)) {
    for (const clip of clips) {
      if (clip.url.startsWith('blob:')) {
        URL.revokeObjectURL(clip.url);
      }
    }
  }
}

export function PlaygroundPage() {
  const [mode, setMode] = useState<SourceMode>('demo');
  const [draftPack, setDraftPack] = useState<VoicePack | null>(null);
  const [hasDraft] = useState<boolean>(() => hasSession());
  const [loadingDraft, setLoadingDraft] = useState(false);

  const [communityPacks, setCommunityPacks] = useState<VoicePackMeta[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [packsError, setPacksError] = useState<string | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<string>('');

  const draftRef = useRef<VoicePack | null>(null);

  useEffect(() => {
    draftRef.current = draftPack;
  }, [draftPack]);

  useEffect(() => {
    return () => {
      revokePackUrls(draftRef.current);
    };
  }, []);

  // Load community packs for the picker (debounced on searchQuery)
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoadingPacks(true);
      setPacksError(null);
      try {
        const result = await listVoicePacks(
          { sort: 'top', q: searchQuery.trim() },
          0,
          30,
        );
        if (cancelled) return;
        setCommunityPacks(result.packs);
        setSelectedPackId((curr) => {
          if (curr && result.packs.some((p) => p.id === curr)) return curr;
          return result.packs[0]?.id ?? '';
        });
      } catch {
        if (!cancelled) {
          setPacksError('Could not load community voice packs.');
        }
      } finally {
        if (!cancelled) setLoadingPacks(false);
      }
    }, searchQuery ? 250 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const handleSelectDraft = async () => {
    setMode('draft');
    if (draftPack) return;
    setLoadingDraft(true);
    try {
      const loaded = await loadSession();
      if (loaded) {
        revokePackUrls(draftRef.current);
        setDraftPack(loaded);
      }
    } finally {
      setLoadingDraft(false);
    }
  };

  const selectedCommunityPack = useMemo(
    () => communityPacks.find((p) => p.id === selectedPackId) ?? communityPacks[0] ?? null,
    [communityPacks, selectedPackId],
  );

  const activeSource: PlaygroundVoiceSource = useMemo(() => {
    if (mode === 'draft' && draftPack) {
      return createBuilderVoiceSource(draftPack);
    }
    if (mode === 'community' && selectedCommunityPack) {
      return createCommunityVoiceSource(selectedCommunityPack);
    }
    return createDemoVoiceSource();
  }, [draftPack, mode, selectedCommunityPack]);

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div>
        <h2 className="text-2xl font-bold text-mew-text">Cat Playground</h2>
        <p className="text-sm text-mew-muted mt-1">
          Audition voice packs on stage, test pitch shifts, and hear your cat sing before loading them in-game.
        </p>
      </div>

      {/* Source Selector Bar */}
      <div className="bg-mew-surface rounded-xl border border-mew-border/30 p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMode('demo')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'demo'
                ? 'bg-mew-accent text-white'
                : 'bg-mew-bg text-mew-muted hover:text-mew-text border border-mew-border/20'
            }`}
          >
            Demo Cat
          </button>

          <button
            type="button"
            onClick={() => setMode('community')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'community'
                ? 'bg-mew-accent text-white'
                : 'bg-mew-bg text-mew-muted hover:text-mew-text border border-mew-border/20'
            }`}
          >
            Community Pack
          </button>

          {hasDraft && (
            <button
              type="button"
              onClick={() => void handleSelectDraft()}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                mode === 'draft'
                  ? 'bg-mew-accent text-white'
                  : 'bg-mew-bg text-mew-muted hover:text-mew-text border border-mew-border/20'
              }`}
            >
              {loadingDraft ? 'Loading Draft...' : 'Saved Builder Draft'}
            </button>
          )}

          <Link
            to="/create"
            className="ml-auto text-xs text-mew-muted hover:text-mew-accent transition-colors"
          >
            Record your own pack &rarr;
          </Link>
        </div>

        {mode === 'community' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search community packs..."
              aria-label="Search community packs"
              className="rounded-lg bg-mew-bg border border-mew-border/25 px-3 py-2 text-xs text-mew-text placeholder:text-mew-muted/60 focus:outline-none focus:border-mew-accent"
            />
            <select
              aria-label="Select community voice pack"
              value={selectedCommunityPack?.id ?? ''}
              onChange={(e) => setSelectedPackId(e.target.value)}
              disabled={loadingPacks || communityPacks.length === 0}
              className="rounded-lg bg-mew-bg border border-mew-border/25 px-3 py-2 text-xs text-mew-text focus:outline-none focus:border-mew-accent disabled:opacity-60"
            >
              {loadingPacks && <option value="">Loading packs...</option>}
              {!loadingPacks && communityPacks.length === 0 && (
                <option value="">No packs found</option>
              )}
              {communityPacks.map((pack) => (
                <option key={pack.id} value={pack.id}>
                  {pack.name} — by {pack.steamName || pack.author || 'Anonymous'}
                </option>
              ))}
            </select>
            {packsError && (
              <p className="text-xs text-red-400 sm:col-span-2">{packsError}</p>
            )}
          </div>
        )}
      </div>

      <CatPlayground source={activeSource} />
    </div>
  );
}
