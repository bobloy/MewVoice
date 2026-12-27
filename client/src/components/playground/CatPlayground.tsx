/**
 * Focused Single-Cat Studio Playground for MewVoice.
 * Works with any PlaygroundVoiceSource (live Pack Builder clips, Community
 * Library packs, Desktop installed packs, or the built-in Demo Cat).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VOICE_ACTIONS, type VoiceAction } from '@/types/voicepack';
import {
  cycleCatAccessory,
  cycleCatCoat,
  generateCatTraits,
  type CatTraits,
} from '@/lib/playground/catTraits';
import { PIANO_KEYS, PLAYGROUND_MELODIES } from '@/lib/playground/melodies';
import {
  PlaygroundAudioEngine,
  computeEffectivePitch,
  semitonesToPlaybackRate,
} from '@/lib/playground/playgroundAudio';
import type { PlaygroundVoiceSource } from '@/lib/playground/voiceSources';
import { CatStageSvg, type CatStageAction } from './CatStageSvg';

interface CatPlaygroundProps {
  source: PlaygroundVoiceSource;
  /** Compact mode trims outer chrome when embedded inside a modal or drawer */
  compact?: boolean;
}

const ACTION_META: Record<VoiceAction, { icon: string; hotkey: string; shortHint: string }> = {
  Normal: { icon: '💬', hotkey: '1', shortHint: 'Meow' },
  Hit: { icon: '💥', hotkey: '2', shortHint: 'Ouch' },
  Angry: { icon: '💢', hotkey: '3', shortHint: 'Growl' },
  Happy: { icon: '✨', hotkey: '4', shortHint: 'Chirp' },
  Death: { icon: '👻', hotkey: '5', shortHint: 'Faint' },
  Sad: { icon: '💧', hotkey: '6', shortHint: 'Whine' },
  Hiss: { icon: '⚡', hotkey: '7', shortHint: 'Spit' },
  Purr: { icon: '💛', hotkey: '8', shortHint: 'Vibe' },
  Sing: { icon: '🎵', hotkey: '9', shortHint: 'Note' },
};

const PIANO_KEY_BY_CODE = new Map<string, number>(
  PIANO_KEYS.map((k) => [`Key${k.shortcut}`, k.semitone]),
);

const ACCESSORY_LABELS: Record<CatTraits['accessory'], string> = {
  none: 'No Accessory',
  collar: 'Bell Collar',
  bowtie: 'Bowtie',
  bandana: 'Bandana',
  crown: 'Crown',
};

export function CatPlayground({ source, compact = false }: CatPlaygroundProps) {
  const [traits, setTraits] = useState<CatTraits>(() => generateCatTraits(source.id));
  const [activeAction, setActiveAction] = useState<CatStageAction>('Idle');
  const [mouthOpen, setMouthOpen] = useState(0);
  const [isBlinking, setIsBlinking] = useState(false);

  const [basePitch, setBasePitch] = useState(0);
  const [randomPitch, setRandomPitch] = useState(false);
  const [lastPitchUsed, setLastPitchUsed] = useState<number | null>(null);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingAction, setLoadingAction] = useState<VoiceAction | null>(null);

  const [selectedMelodyId, setSelectedMelodyId] = useState<string>(PLAYGROUND_MELODIES[0].id);
  const [isSinging, setIsSinging] = useState(false);
  const [backingTrack, setBackingTrack] = useState(true);
  const [activeNoteSemitone, setActiveNoteSemitone] = useState<number | null>(null);

  const engineRef = useRef<PlaygroundAudioEngine | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);
  const prevSourceIdRef = useRef(source.id);

  const selectedMelody = useMemo(
    () => PLAYGROUND_MELODIES.find((m) => m.id === selectedMelodyId) ?? PLAYGROUND_MELODIES[0],
    [selectedMelodyId],
  );

  const getEngine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new PlaygroundAudioEngine();
    }
    return engineRef.current;
  }, []);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    requestSeqRef.current++;
    clearIdleTimer();
    engineRef.current?.stopAll();
    setIsSinging(false);
    setActiveNoteSemitone(null);
    setActiveAction('Idle');
    setMouthOpen(0);
    setLoadingAction(null);
  }, [clearIdleTimer]);

  // Reset playback and seed a signature cat whenever the selected pack changes
  useEffect(() => {
    if (prevSourceIdRef.current !== source.id) {
      prevSourceIdRef.current = source.id;
      stopPlayback();
      engineRef.current?.clearCache();
      setTraits(generateCatTraits(source.id));
      setStatusLabel(null);
      setErrorMsg(null);
      setLastPitchUsed(null);
    }
  }, [source.id, stopPlayback]);

  // Dispose Web Audio engine on unmount
  useEffect(() => {
    return () => {
      clearIdleTimer();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [clearIdleTimer]);

  // Natural idle blinking loop
  useEffect(() => {
    if (activeAction !== 'Idle') {
      return;
    }

    let blinkEndTimer: ReturnType<typeof setTimeout> | null = null;
    let nextBlinkTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleBlink = () => {
      const delayMs = 2400 + Math.random() * 2600;
      nextBlinkTimer = setTimeout(() => {
        setIsBlinking(true);
        blinkEndTimer = setTimeout(() => {
          setIsBlinking(false);
          scheduleBlink();
        }, 145);
      }, delayMs);
    };

    scheduleBlink();
    return () => {
      if (nextBlinkTimer) clearTimeout(nextBlinkTimer);
      if (blinkEndTimer) clearTimeout(blinkEndTimer);
    };
  }, [activeAction]);

  // 60 fps lip-sync animation frame loop while the cat is speaking or singing
  useEffect(() => {
    if (activeAction === 'Idle') {
      return;
    }

    let rafId = 0;
    const tick = () => {
      const level = engineRef.current?.getMouthLevel() ?? 0;
      setMouthOpen((prev) => prev * 0.35 + level * 0.65);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [activeAction]);

  const singHasDirectClips = (source.clipCounts.Sing ?? 0) > 0;
  const singUsesFallback = !singHasDirectClips && (source.clipCounts.Normal ?? 0) > 0;
  const canSing = singHasDirectClips || singUsesFallback;

  const isActionAvailable = useCallback(
    (action: VoiceAction): boolean => {
      if ((source.clipCounts[action] ?? 0) > 0) return true;
      return action === 'Sing' && (source.clipCounts.Normal ?? 0) > 0;
    },
    [source.clipCounts],
  );

  const triggerAction = useCallback(
    async (action: VoiceAction) => {
      if (!isActionAvailable(action)) return;

      const reqId = ++requestSeqRef.current;
      clearIdleTimer();
      const engine = getEngine();
      engine.stopAll();
      setIsSinging(false);
      setActiveNoteSemitone(null);
      setErrorMsg(null);
      setLoadingAction(action);

      try {
        const loaded = await source.loadActionBuffer(action, engine);
        if (requestSeqRef.current !== reqId) return;
        setLoadingAction(null);

        if (!loaded) {
          setErrorMsg(`No clips available for ${action}.`);
          setActiveAction('Idle');
          return;
        }

        const effectivePitch = computeEffectivePitch(basePitch, randomPitch);
        setLastPitchUsed(effectivePitch);
        setActiveAction(action);
        setStatusLabel(
          loaded.usedFallback
            ? `${loaded.clipLabel ?? action} (Sing fallback)`
            : loaded.clipLabel ?? action,
        );

        await engine.playBuffer(loaded.buffer, {
          semitones: effectivePitch,
          onEnded: () => {
            if (requestSeqRef.current !== reqId) return;
            // Hold Death slightly longer so the ghost animation reads cleanly
            const holdMs = action === 'Death' ? 650 : 180;
            idleTimerRef.current = setTimeout(() => {
              if (requestSeqRef.current !== reqId) return;
              setActiveAction('Idle');
            }, holdMs);
          },
        });
      } catch (err) {
        if (requestSeqRef.current !== reqId) return;
        setLoadingAction(null);
        setActiveAction('Idle');
        setErrorMsg(err instanceof Error ? err.message : `Failed to play ${action}`);
      }
    },
    [basePitch, clearIdleTimer, getEngine, isActionAvailable, randomPitch, source],
  );

  const handleSingNote = useCallback(
    async (noteSemitone: number) => {
      if (!canSing) return;

      const reqId = ++requestSeqRef.current;
      clearIdleTimer();
      const engine = getEngine();
      engine.stopAll();
      setIsSinging(false);
      setErrorMsg(null);
      setLoadingAction('Sing');

      try {
        const loaded = await source.loadActionBuffer('Sing', engine);
        if (requestSeqRef.current !== reqId) return;
        setLoadingAction(null);

        if (!loaded) {
          setErrorMsg('Add a Sing or Normal clip to sing notes.');
          return;
        }

        setActiveAction('Sing');
        setActiveNoteSemitone(noteSemitone);
        setLastPitchUsed(basePitch + noteSemitone);
        setStatusLabel(
          loaded.usedFallback ? 'Singing note (using Normal fallback)' : 'Singing note',
        );

        await engine.playSingNote(loaded.buffer, {
          baseSemitones: basePitch,
          noteSemitone,
          backingTrack,
          onEnded: () => {
            if (requestSeqRef.current !== reqId) return;
            idleTimerRef.current = setTimeout(() => {
              if (requestSeqRef.current !== reqId) return;
              setActiveAction('Idle');
              setActiveNoteSemitone(null);
            }, 220);
          },
        });
      } catch (err) {
        if (requestSeqRef.current !== reqId) return;
        setLoadingAction(null);
        setActiveAction('Idle');
        setActiveNoteSemitone(null);
        setErrorMsg(err instanceof Error ? err.message : 'Failed to sing note');
      }
    },
    [backingTrack, basePitch, canSing, clearIdleTimer, getEngine, source],
  );

  const handleSingMelody = useCallback(async () => {
    if (isSinging) {
      stopPlayback();
      return;
    }
    if (!canSing) return;

    const reqId = ++requestSeqRef.current;
    clearIdleTimer();
    const engine = getEngine();
    engine.stopAll();
    setErrorMsg(null);
    setLoadingAction('Sing');

    try {
      const loaded = await source.loadActionBuffer('Sing', engine);
      if (requestSeqRef.current !== reqId) return;
      setLoadingAction(null);

      if (!loaded) {
        setErrorMsg('Add a Sing or Normal clip to sing a tune.');
        return;
      }

      setIsSinging(true);
      setActiveAction('Sing');
      setStatusLabel(
        loaded.usedFallback
          ? `Singing "${selectedMelody.name}" (using Normal fallback)`
          : `Singing "${selectedMelody.name}"`,
      );

      await engine.startMelody(loaded.buffer, selectedMelody, {
        baseSemitones: basePitch,
        backingTrack,
        onNote: (_idx, semitone) => {
          if (requestSeqRef.current !== reqId) return;
          setActiveNoteSemitone(semitone);
          if (semitone !== null) {
            setLastPitchUsed(basePitch + semitone);
          }
        },
        onComplete: () => {
          if (requestSeqRef.current !== reqId) return;
          setIsSinging(false);
          setActiveAction('Idle');
          setActiveNoteSemitone(null);
        },
      });
    } catch (err) {
      if (requestSeqRef.current !== reqId) return;
      setLoadingAction(null);
      setIsSinging(false);
      setActiveAction('Idle');
      setActiveNoteSemitone(null);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to play melody');
    }
  }, [backingTrack, basePitch, canSing, clearIdleTimer, getEngine, isSinging, selectedMelody, source, stopPlayback]);

  // Petting the cat directly on stage picks Purr -> Happy -> Normal
  const handlePetCat = useCallback(() => {
    const preferred: VoiceAction[] = ['Purr', 'Happy', 'Normal'];
    const match = preferred.find((a) => isActionAvailable(a));
    if (match) {
      void triggerAction(match);
    }
  }, [isActionAvailable, triggerAction]);

  // Keyboard shortcuts: 1-9 for actions, A-K for mini piano, Space/Escape to stop
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === 'Escape') {
        stopPlayback();
        return;
      }

      const digitIndex = Number(event.key) - 1;
      if (event.key >= '1' && event.key <= '9' && digitIndex >= 0 && digitIndex < VOICE_ACTIONS.length) {
        event.preventDefault();
        void triggerAction(VOICE_ACTIONS[digitIndex]);
        return;
      }

      const pianoSemitone = PIANO_KEY_BY_CODE.get(event.code);
      if (pianoSemitone !== undefined && !event.repeat && canSing) {
        event.preventDefault();
        void handleSingNote(pianoSemitone);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canSing, handleSingNote, stopPlayback, triggerAction]);

  const effectiveRate = semitonesToPlaybackRate(basePitch);
  const totalPackClips = VOICE_ACTIONS.reduce((sum, a) => sum + (source.clipCounts[a] ?? 0), 0);

  return (
    <div
      className={`bg-mew-surface rounded-xl border border-mew-border/30 ${
        compact ? 'p-4' : 'p-5 sm:p-6'
      }`}
    >
      {/* Top Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base sm:text-lg font-bold text-mew-text truncate">{source.name}</h3>
            {source.isDemo && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-mew-highlight/40 text-mew-text">
                Demo Synth
              </span>
            )}
          </div>
          <p className="text-xs text-mew-muted">
            {source.subtitle ? `${source.subtitle} · ` : ''}
            Starring <span className="text-mew-text font-medium">{traits.name}</span> ({traits.coat.label})
          </p>
        </div>

        {/* Original Cat Customizer Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTraits(generateCatTraits())}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-mew-bg hover:bg-mew-highlight/40 text-mew-text border border-mew-border/20 transition-colors"
            title="Generate a brand new random original cat"
          >
            New Cat
          </button>
          <button
            type="button"
            onClick={() => setTraits((prev) => cycleCatCoat(prev))}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-mew-bg hover:bg-mew-highlight/40 text-mew-muted hover:text-mew-text border border-mew-border/20 transition-colors"
            title="Cycle coat palette"
          >
            Coat: {traits.coat.label}
          </button>
          <button
            type="button"
            onClick={() => setTraits((prev) => cycleCatAccessory(prev))}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-mew-bg hover:bg-mew-highlight/40 text-mew-muted hover:text-mew-text border border-mew-border/20 transition-colors"
            title="Cycle stage accessory"
          >
            {ACCESSORY_LABELS[traits.accessory]}
          </button>
        </div>
      </div>

      {/* Main 2-column Studio Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Cat Stage + Pitch Controls */}
        <div className="lg:col-span-6 space-y-3">
          <div className="relative">
            <CatStageSvg
              traits={traits}
              action={activeAction}
              mouthOpen={activeAction === 'Idle' ? 0 : mouthOpen}
              isBlinking={activeAction === 'Idle' && isBlinking}
              singNoteSemitone={activeNoteSemitone}
              onPetCat={handlePetCat}
            />

            {/* Floating status pill */}
            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-mew-muted px-1">
              <span className="truncate">
                {loadingAction
                  ? `Loading ${loadingAction}...`
                  : activeAction !== 'Idle'
                    ? statusLabel || activeAction
                    : totalPackClips > 0
                      ? 'Click the cat to pet, or press keys 1-9'
                      : 'Record or upload at least one clip to test your cat'}
              </span>
              {lastPitchUsed !== null && (
                <span className="flex-shrink-0 font-mono text-[11px] text-mew-text/80">
                  {lastPitchUsed >= 0 ? `+${lastPitchUsed}` : lastPitchUsed} st
                </span>
              )}
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-red-800/50 bg-red-950/40 px-3 py-2 text-xs text-red-200 flex items-center justify-between gap-2"
            >
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-red-300 hover:text-white"
                aria-label="Dismiss error"
              >
                ✕
              </button>
            </div>
          )}

          {/* Pitch Slider & Randomize Toggle */}
          <div className="rounded-lg bg-mew-bg/60 border border-mew-border/20 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="playground-pitch-slider" className="text-xs font-medium text-mew-text">
                Voice Pitch:{' '}
                <span className="font-mono text-mew-accent">
                  {basePitch > 0 ? `+${basePitch}` : basePitch} st ({effectiveRate.toFixed(2)}x)
                </span>
              </label>
              <div className="flex items-center gap-2">
                {basePitch !== 0 && (
                  <button
                    type="button"
                    onClick={() => setBasePitch(0)}
                    className="text-[11px] text-mew-muted hover:text-mew-text underline"
                  >
                    Reset
                  </button>
                )}
                <label className="inline-flex items-center gap-1.5 text-xs text-mew-muted cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={randomPitch}
                    onChange={(e) => setRandomPitch(e.target.checked)}
                    className="accent-mew-accent rounded"
                  />
                  Random (±5 st)
                </label>
              </div>
            </div>
            <input
              id="playground-pitch-slider"
              type="range"
              min={-12}
              max={12}
              step={1}
              value={basePitch}
              onChange={(e) => setBasePitch(Number(e.target.value))}
              className="w-full accent-mew-accent cursor-pointer"
            />
            <div className="flex justify-between text-[10px] text-mew-muted/70 font-mono">
              <span>-12 st (Deep)</span>
              <span>0 (Natural)</span>
              <span>+12 st (High)</span>
            </div>
          </div>
        </div>

        {/* Right: 9 Voice Action Buttons + Sing Studio */}
        <div className="lg:col-span-6 space-y-4">
          {/* 9 Voice Actions Grid */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-mew-muted">
                Voice Actions
              </h4>
              {activeAction !== 'Idle' && (
                <button
                  type="button"
                  onClick={stopPlayback}
                  className="text-xs text-mew-accent hover:underline"
                >
                  Stop (Esc)
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {VOICE_ACTIONS.map((action) => {
                const count = source.clipCounts[action] ?? 0;
                const available = isActionAvailable(action);
                const isActive = activeAction === action && !isSinging;
                const isLoading = loadingAction === action;
                const meta = ACTION_META[action];
                const isFallbackSing = action === 'Sing' && singUsesFallback;

                return (
                  <button
                    key={action}
                    type="button"
                    disabled={!available || isLoading}
                    onClick={() => void triggerAction(action)}
                    className={`relative flex flex-col items-center justify-center rounded-lg px-2 py-2.5 border text-center transition-all ${
                      isActive
                        ? 'bg-mew-accent text-white border-mew-accent shadow-sm scale-[0.98]'
                        : available
                          ? 'bg-mew-bg/70 hover:bg-mew-highlight/35 text-mew-text border-mew-border/25 hover:border-mew-accent/50'
                          : 'bg-mew-bg/30 text-mew-muted/40 border-mew-border/10 cursor-not-allowed'
                    }`}
                    title={
                      isFallbackSing
                        ? 'Sing (uses first Normal clip as fallback)'
                        : available
                          ? `Play ${action} (${count} clip${count === 1 ? '' : 's'}) [Key ${meta.hotkey}]`
                          : `No ${action} clips in this pack`
                    }
                  >
                    <span className="absolute top-1 left-1.5 text-[10px] opacity-45 font-mono">
                      {meta.hotkey}
                    </span>
                    <span className="text-lg leading-none mb-1">{meta.icon}</span>
                    <span className="text-xs font-semibold leading-tight">{action}</span>
                    <span
                      className={`text-[10px] mt-0.5 ${
                        isActive ? 'text-white/85' : 'text-mew-muted'
                      }`}
                    >
                      {isLoading
                        ? 'Loading...'
                        : isFallbackSing
                          ? 'via Normal'
                          : source.isDemo
                            ? meta.shortHint
                            : count > 0
                              ? `${count} clip${count === 1 ? '' : 's'}`
                              : 'Empty'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Sing a Tune Studio */}
          <div className="rounded-lg bg-mew-bg/60 border border-mew-border/20 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-mew-text">
                  Sing Studio
                </h4>
                <p className="text-[11px] text-mew-muted">
                  {singUsesFallback
                    ? 'No Sing clip — singing with your first Normal clip (matches in-game fallback).'
                    : canSing
                      ? 'Plays a melody by pitch-shifting your Sing clip across notes.'
                      : 'Add a Sing or Normal clip to hear your cat sing.'}
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-mew-muted cursor-pointer select-none flex-shrink-0">
                <input
                  type="checkbox"
                  checked={backingTrack}
                  onChange={(e) => setBackingTrack(e.target.checked)}
                  className="accent-mew-accent rounded"
                />
                Backing
              </label>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <select
                aria-label="Choose singing melody"
                value={selectedMelodyId}
                onChange={(e) => setSelectedMelodyId(e.target.value)}
                disabled={isSinging}
                className="flex-1 rounded-lg bg-mew-surface border border-mew-border/25 px-3 py-2 text-xs text-mew-text focus:outline-none focus:border-mew-accent disabled:opacity-60"
              >
                {PLAYGROUND_MELODIES.map((melody) => (
                  <option key={melody.id} value={melody.id}>
                    {melody.name} — {melody.description}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={!canSing || (loadingAction === 'Sing' && !isSinging)}
                onClick={() => void handleSingMelody()}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-all flex-shrink-0 ${
                  isSinging
                    ? 'bg-red-700 hover:bg-red-600 text-white'
                    : 'bg-mew-accent hover:brightness-115 disabled:bg-mew-bg disabled:text-mew-muted/40 text-white'
                }`}
              >
                {isSinging ? 'Stop Singing' : 'Sing a Tune'}
              </button>
            </div>

            {/* Interactive 1-Octave Mini Piano */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-mew-muted uppercase tracking-wider">
                  Play Notes (Keys A–K)
                </span>
              </div>
              <div className="grid grid-cols-8 gap-1">
                {PIANO_KEYS.map((key) => {
                  const pressed = activeAction === 'Sing' && activeNoteSemitone === key.semitone;
                  return (
                    <button
                      key={key.label}
                      type="button"
                      disabled={!canSing}
                      onClick={() => void handleSingNote(key.semitone)}
                      className={`flex flex-col items-center justify-between py-2 px-1 rounded border text-xs font-semibold transition-all ${
                        pressed
                          ? 'bg-mew-accent text-white border-mew-accent -translate-y-0.5'
                          : canSing
                            ? 'bg-mew-surface hover:bg-mew-highlight/40 text-mew-text border-mew-border/25'
                            : 'bg-mew-surface/40 text-mew-muted/40 border-mew-border/10 cursor-not-allowed'
                      }`}
                      title={`Sing ${key.label} (+${key.semitone} st) [Key ${key.shortcut}]`}
                    >
                      <span>{key.label}</span>
                      <span className="text-[9px] font-mono opacity-55 mt-1">{key.shortcut}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
