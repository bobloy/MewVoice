import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import {
  VoicePack,
  VoiceAction,
  VoiceGender,
  AudioClip,
  VOICE_ACTIONS,
  CORE_ACTIONS,
  ACTION_RECOMMENDED_CLIPS,
  AUDIO_REQUIREMENTS,
} from '@/types/voicepack';
import { ActionRecorder } from '@/components/recorder/ActionRecorder';
import { ResumeSessionModal } from '@/components/pack-builder/ResumeSessionModal';
import { CatPlayground } from '@/components/playground/CatPlayground';
import { SteamSignInButton } from '@/components/ui/SteamSignInButton';
import { createBuilderVoiceSource } from '@/lib/playground/voiceSources';
import {
  uploadVoicePack,
  publishVoicePack,
  getDownloadUrl,
  getPublishedDownloadUrl,
} from '@/lib/api';
import { convertToGameWav } from '@/lib/audioConverter';
import { validateAudioClip, generateClipId } from '@/lib/audio';
import { analyzeVoicePack } from '@/lib/packDoctor';
import { useAuth } from '@/hooks/useAuth';
import { hasSession, sessionSavedAt, saveSession, loadSession, clearSession } from '@/lib/sessionCache';

function createEmptyClips(): Record<VoiceAction, AudioClip[]> {
  const clips: Partial<Record<VoiceAction, AudioClip[]>> = {};
  for (const action of VOICE_ACTIONS) clips[action] = [];
  return clips as Record<VoiceAction, AudioClip[]>;
}

function revokeClipUrl(url: string) {
  if (url.startsWith('blob:')) {
    URL.revokeObjectURL(url);
  }
}

function revokePackUrls(clipsByAction: Record<VoiceAction, AudioClip[]>) {
  for (const clips of Object.values(clipsByAction)) {
    for (const clip of clips) {
      revokeClipUrl(clip.url);
    }
  }
}

export function PackBuilder() {
  const { user, login } = useAuth();

  const [pack, setPack] = useState<VoicePack>({
    name: '',
    author: '',
    gender: 'male',
    description: '',
    clips: createEmptyClips(),
  });

  const packAuthor = pack.author || user?.personaName || '';
  const packClipsRef = useRef(pack.clips);

  useEffect(() => {
    packClipsRef.current = pack.clips;
  }, [pack.clips]);

  // Revoke all clip object URLs when leaving the builder
  useEffect(() => {
    return () => {
      revokePackUrls(packClipsRef.current);
    };
  }, []);

  // Session persistence -------------------------------------------------------
  const [resumeModalSavedAt, setResumeModalSavedAt] = useState<Date | null>(() =>
    hasSession() ? sessionSavedAt() : null
  );
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Auto-save whenever the pack changes (debounced 1 s).
  // Only persist once the user has at least one clip so we don't overwrite a
  // real session with a blank slate on initial render.
  useEffect(() => {
    const totalClipsNow = Object.values(pack.clips).reduce((s, a) => s + a.length, 0);
    if (totalClipsNow === 0) return;

    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(() => {
      saveSession(pack);
    }, 1000);

    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    };
  }, [pack]);

  const handleResume = useCallback(async () => {
    const saved = await loadSession();
    if (saved) {
      revokePackUrls(packClipsRef.current);
      setPack(saved);
    }
    setResumeModalSavedAt(null);
  }, []);

  const handleDiscard = useCallback(() => {
    clearSession();
    setResumeModalSavedAt(null);
  }, []);
  // ---------------------------------------------------------------------------

  const [buildStatus, setBuildStatus] = useState<'idle' | 'converting' | 'building' | 'done' | 'error'>('idle');
  const [conversionProgress, setConversionProgress] = useState({ done: 0, total: 0 });
  const [buildId, setBuildId] = useState<string | null>(null);
  const [claimToken, setClaimToken] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [publishStatus, setPublishStatus] = useState<'idle' | 'publishing' | 'published' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [playgroundOpen, setPlaygroundOpen] = useState(false);

  const builderPlaygroundSource = useMemo(() => createBuilderVoiceSource(pack), [pack]);

  const doctorReport = useMemo(() => analyzeVoicePack(pack), [pack]);
  const totalClips = Object.values(pack.clips).reduce((sum, arr) => sum + arr.length, 0);
  const missingCore = CORE_ACTIONS.filter((a) => pack.clips[a].length === 0);
  const canBuild = doctorReport.status !== 'blocked';
  const meetsRecommended = VOICE_ACTIONS.every(
    (action) => pack.clips[action].length >= ACTION_RECOMMENDED_CLIPS[action].recommended
  );

  const handleAddClip = useCallback((clip: AudioClip) => {
    setPack((prev) => ({
      ...prev,
      clips: {
        ...prev.clips,
        [clip.action]: [...prev.clips[clip.action], clip],
      },
    }));
  }, []);

  const handleRemoveClip = useCallback((action: VoiceAction, clipId: string) => {
    const removed = packClipsRef.current[action].find((c) => c.id === clipId);
    if (removed) revokeClipUrl(removed.url);

    setPack((prev) => ({
      ...prev,
      clips: {
        ...prev.clips,
        [action]: prev.clips[action].filter((c) => c.id !== clipId),
      },
    }));
  }, []);

  const handleUpdateClip = useCallback((updatedClip: AudioClip) => {
    const previous = packClipsRef.current[updatedClip.action].find((c) => c.id === updatedClip.id);
    if (previous && previous.url !== updatedClip.url) {
      revokeClipUrl(previous.url);
    }

    setPack((prev) => ({
      ...prev,
      clips: {
        ...prev.clips,
        [updatedClip.action]: prev.clips[updatedClip.action].map((c) =>
          c.id === updatedClip.id ? updatedClip : c
        ),
      },
    }));
  }, []);

  const handleMoveClip = useCallback((clipId: string, fromAction: VoiceAction, toAction: VoiceAction) => {
    setPack((prev) => {
      if (prev.clips[toAction].length >= AUDIO_REQUIREMENTS.maxClipsPerAction) return prev;
      const clipToMove = prev.clips[fromAction].find(c => c.id === clipId);
      if (!clipToMove) return prev;

      const validation = validateAudioClip(clipToMove.blob, clipToMove.duration, toAction);
      const movedClip: AudioClip = {
        ...clipToMove,
        action: toAction,
        isValid: validation.valid,
        validationErrors: validation.errors,
        validationWarnings: validation.warnings,
      };

      return {
        ...prev,
        clips: {
          ...prev.clips,
          [fromAction]: prev.clips[fromAction].filter(c => c.id !== clipId),
          [toAction]: [...prev.clips[toAction], movedClip],
        }
      };
    });
  }, []);

  const handleCopyClip = useCallback((clipId: string, fromAction: VoiceAction, toAction: VoiceAction) => {
    const currentClips = packClipsRef.current;
    const clipToCopy = currentClips[fromAction].find((c) => c.id === clipId);
    if (!clipToCopy) return;

    const currentTotal = Object.values(currentClips).reduce((sum, arr) => sum + arr.length, 0);
    if (
      currentClips[toAction].length >= AUDIO_REQUIREMENTS.maxClipsPerAction ||
      currentTotal >= AUDIO_REQUIREMENTS.maxTotalClips
    ) {
      return;
    }

    const validation = validateAudioClip(clipToCopy.blob, clipToCopy.duration, toAction);
    const copiedClip: AudioClip = {
      ...clipToCopy,
      id: generateClipId(),
      url: URL.createObjectURL(clipToCopy.blob),
      action: toAction,
      isValid: validation.valid,
      validationErrors: validation.errors,
      validationWarnings: validation.warnings,
    };

    setPack((prev) => ({
      ...prev,
      clips: {
        ...prev.clips,
        [toAction]: [...prev.clips[toAction], copiedClip],
      },
    }));
  }, []);



  const handleBuild = async () => {
    if (!canBuild) return;

    setErrorMsg('');

    // Phase 1: Convert all clips to WAV client-side (PCM encode offloaded to Web Worker)
    setBuildStatus('converting');
    const allClips: { action: VoiceAction; clip: AudioClip }[] = [];
    for (const [action, clips] of Object.entries(pack.clips)) {
      for (const clip of clips) {
        allClips.push({ action: action as VoiceAction, clip });
      }
    }
    setConversionProgress({ done: 0, total: allClips.length });

    const convertedClips: Record<string, { blob: Blob; action: string }[]> = {};
    try {
      for (let i = 0; i < allClips.length; i++) {
        const { action, clip } = allClips[i];
        const { wavBlob } = await convertToGameWav(clip.blob);
        if (!convertedClips[action]) convertedClips[action] = [];
        convertedClips[action].push({ blob: wavBlob, action });
        setConversionProgress({ done: i + 1, total: allClips.length });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Audio conversion failed');
      setBuildStatus('error');
      return;
    }

    // Phase 2: Build a VoicePack with WAV blobs and upload
    setBuildStatus('building');
    try {
      const wavPack: VoicePack = {
        ...pack,
        author: packAuthor,
        clips: Object.fromEntries(
          VOICE_ACTIONS.map((action) => [
            action,
            (convertedClips[action] || []).map((c, idx) => ({
              ...pack.clips[action][idx],
              blob: c.blob,
              fileName: `${action}_${idx + 1}.wav`,
            })),
          ]),
        ) as Record<VoiceAction, AudioClip[]>,
      };
      const result = await uploadVoicePack(wavPack);
      setBuildId(result.id);
      setClaimToken(result.claimToken ?? null);
      setDownloadUrl(getDownloadUrl(result.id));
      setBuildStatus('done');
      clearSession();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Build failed');
      setBuildStatus('error');
    }
  };

  const handlePublish = async () => {
    if (!buildId) return;
    setPublishStatus('publishing');
    try {
      await publishVoicePack(buildId, claimToken ?? undefined);
      setDownloadUrl(getPublishedDownloadUrl(buildId));
      setPublishStatus('published');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Publish failed';
      if (msg.includes('Login required')) {
        setErrorMsg('You need to sign in with Steam to publish.');
      } else {
        setErrorMsg(msg);
      }
      setPublishStatus('error');
    }
  };

  const handleReset = () => {
    clearSession();
    revokePackUrls(packClipsRef.current);
    setPack({
      name: '',
      author: user?.personaName || '',
      gender: 'male',
      description: '',
      clips: createEmptyClips(),
    });
    setBuildStatus('idle');
    setBuildId(null);
    setClaimToken(null);
    setDownloadUrl(null);
    setPublishStatus('idle');
    setErrorMsg('');
  };

  return (
    <div className="max-w-4xl mx-auto">
      {resumeModalSavedAt && (
        <ResumeSessionModal
          savedAt={resumeModalSavedAt}
          onResume={handleResume}
          onDiscard={handleDiscard}
        />
      )}
      {/* Pack metadata — hidden after build since ZIP is already created */}
      {buildStatus !== 'done' && (
        <>
          <div className="bg-mew-surface rounded-xl p-6 mb-6 border border-mew-border/30">
            <h2 className="text-2xl font-bold mb-4">Voice Pack Info</h2>
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-sm text-mew-muted mb-1">Pack Name *</label>
                  <input
                    type="text"
                    value={pack.name}
                    onChange={(e) => setPack((p) => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Grumpy Alley Cat"
                    maxLength={50}
                    className="w-full bg-mew-bg border border-mew-border/50 rounded-lg px-4 py-2 text-mew-text placeholder:text-mew-muted/50 focus:outline-none focus:border-mew-accent"
                  />
                </div>
                <div>
                  <label className="block text-sm text-mew-muted mb-1">Voice Gender</label>
                  <select
                    value={pack.gender}
                    onChange={(e) => setPack((p) => ({ ...p, gender: e.target.value as VoiceGender }))}
                    className="w-full bg-mew-bg border border-mew-border/50 rounded-lg px-4 py-2 text-mew-text focus:outline-none focus:border-mew-accent"
                  >
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                  </select>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-sm text-mew-muted">Description</label>
                  <span className={`text-xs ${pack.description.length > 180 ? 'text-amber-400' : 'text-mew-muted/50'}`}>
                    {pack.description.length}/200
                  </span>
                </div>
                <input
                  type="text"
                  value={pack.description}
                  onChange={(e) => setPack((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Short note about this voice pack (optional)"
                  maxLength={200}
                  className="w-full bg-mew-bg border border-mew-border/50 rounded-lg px-4 py-2 text-mew-text placeholder:text-mew-muted/50 focus:outline-none focus:border-mew-accent"
                />
              </div>
            </div>
          </div>


          {/* Progress bar + Cat Playground toggle */}
          <div className="bg-mew-surface rounded-xl p-4 mb-6 border border-mew-border/30">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm mb-2">
              <span className="text-mew-muted">Progress</span>
              <div className="flex items-center gap-3">
                <span className="text-mew-text font-medium">{totalClips} clips recorded</span>
                <button
                  type="button"
                  onClick={() => setPlaygroundOpen((prev) => !prev)}
                  aria-expanded={playgroundOpen}
                  className={`text-xs px-3 py-1 rounded-lg font-medium transition-colors border ${
                    playgroundOpen
                      ? 'bg-mew-accent text-white border-mew-accent'
                      : 'bg-mew-bg hover:bg-mew-highlight/35 text-mew-text border-mew-border/30'
                  }`}
                >
                  {playgroundOpen ? 'Hide Cat Playground' : '🐱 Test in Cat Playground'}
                </button>
              </div>
            </div>
            <div className="w-full bg-mew-bg rounded-full h-2">
              <div
                className={`h-2 rounded-full transition-all ${meetsRecommended ? 'bg-green-500' : 'bg-mew-accent'}`}
                style={{
                  width: `${Math.min(100, (totalClips / (VOICE_ACTIONS.length * 4)) * 100)}%`,
                }}
              />
            </div>
          </div>

          {playgroundOpen && (
            <div className="mb-6">
              <CatPlayground source={builderPlaygroundSource} compact />
            </div>
          )}
        </>
      )}

      {/* Action recorders */}
      {buildStatus !== 'done' && (
        <div className="space-y-4 mb-8">
          {VOICE_ACTIONS.map((action) => (
            <ActionRecorder
              key={action}
              action={action}
              clips={pack.clips[action]}
              totalClips={totalClips}
              normalClips={action === 'Sing' ? pack.clips.Normal : undefined}
              onAddClip={handleAddClip}
              onRemoveClip={(clipId) => handleRemoveClip(action, clipId)}
              onUpdateClip={handleUpdateClip}
              onMoveClip={(clipId, toAction) => handleMoveClip(clipId, action, toAction)}
              onCopyClip={(clipId, toAction, fromAction) => handleCopyClip(clipId, fromAction || action, toAction)}
            />
          ))}
        </div>
      )}

      {/* Build / Download / Publish section */}
      {buildStatus !== 'done' && (
        <div className="bg-mew-surface rounded-xl p-4 mb-4 border border-mew-border/30">
          <button
            type="button"
            onClick={() => setDoctorOpen((prev) => !prev)}
            aria-expanded={doctorOpen}
            className="w-full flex items-center justify-between text-left"
          >
            <span className="text-sm font-semibold text-mew-text">Pack Doctor</span>
            <span
              className={`text-xs px-2 py-0.5 rounded-full ${
                doctorReport.status === 'ready'
                  ? 'bg-green-900/40 text-green-400'
                  : doctorReport.status === 'warnings'
                    ? 'bg-amber-900/40 text-amber-400'
                    : 'bg-red-900/40 text-red-400'
              }`}
            >
              {doctorReport.status === 'ready'
                ? 'Ready'
                : doctorReport.status === 'warnings'
                  ? `${doctorReport.issues.length} warning${doctorReport.issues.length === 1 ? '' : 's'}`
                  : `${doctorReport.issues.filter((i) => i.severity === 'error').length} issue${doctorReport.issues.filter((i) => i.severity === 'error').length === 1 ? '' : 's'} to fix`}
            </span>
          </button>
          {doctorOpen && doctorReport.issues.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs border-t border-mew-border/20 pt-2">
              {doctorReport.issues.map((issue, idx) => (
                <li
                  key={idx}
                  className={issue.severity === 'error' ? 'text-red-400' : 'text-amber-400'}
                >
                  {issue.severity === 'error' ? '✕ ' : '⚠ '}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="bg-mew-surface rounded-xl p-6 border border-mew-border/30">
        {buildStatus === 'done' && downloadUrl ? (
          <div className="text-center space-y-4">
            <p className="text-green-400 text-lg font-bold">Voice pack ready!</p>

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <a
                href={downloadUrl}
                className="inline-flex items-center justify-center gap-2 bg-green-700 hover:bg-green-600 text-white py-3 px-8 rounded-lg font-bold text-lg transition-colors"
              >
                Download ZIP
              </a>

              {publishStatus === 'published' ? (
                <div className="inline-flex items-center justify-center gap-2 bg-green-900/30 text-green-400 py-3 px-8 rounded-lg font-bold text-lg">
                  Published!
                </div>
              ) : user ? (
                <button
                  onClick={handlePublish}
                  disabled={publishStatus === 'publishing'}
                  className="inline-flex items-center justify-center gap-2 bg-mew-accent hover:brightness-125 disabled:bg-gray-700 disabled:text-gray-500 text-white py-3 px-8 rounded-lg font-bold text-lg transition-all"
                >
                  {publishStatus === 'publishing' ? 'Publishing...' : 'Publish to Library'}
                </button>
              ) : (
                <div className="inline-flex items-center justify-center gap-3">
                  <SteamSignInButton onClick={login} />
                  <span className="text-mew-muted text-sm">to publish</span>
                </div>
              )}
            </div>

            {publishStatus === 'error' && (
              <p className="text-red-400 text-sm">{errorMsg || 'Failed to publish. Try again?'}</p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-4 pt-1">
              <button
                type="button"
                onClick={() => setPlaygroundOpen((prev) => !prev)}
                className="text-mew-accent hover:underline text-sm font-medium transition-colors"
              >
                {playgroundOpen ? 'Hide Cat Playground' : '🐱 Test in Cat Playground'}
              </button>
              <button
                onClick={handleReset}
                className="text-mew-muted hover:text-mew-text text-sm underline transition-colors"
              >
                Create another voice pack
              </button>
            </div>

            {playgroundOpen && (
              <div className="text-left pt-4">
                <CatPlayground source={builderPlaygroundSource} compact />
              </div>
            )}
          </div>
        ) : (
          <>
            <button
              onClick={handleBuild}
              disabled={buildStatus === 'building' || buildStatus === 'converting' || !canBuild}
              className="w-full bg-mew-accent hover:brightness-125 disabled:bg-gray-700 disabled:text-gray-500 text-white py-3 px-8 rounded-lg font-bold text-lg transition-all"
            >
              {buildStatus === 'converting'
                ? `Converting audio... (${conversionProgress.done}/${conversionProgress.total})`
                : buildStatus === 'building'
                  ? 'Uploading...'
                  : 'Build Voice Pack'}
            </button>
            {!canBuild && (
              <p className="text-mew-muted text-sm mt-2 text-center">
                {!pack.name.trim() && missingCore.length > 0
                  ? `Need a pack name and clips for: ${missingCore.join(', ')}`
                  : !pack.name.trim()
                    ? 'Enter a pack name to build'
                    : missingCore.length > 0
                      ? `Still need clips for: ${missingCore.join(', ')}`
                      : 'Fix validation issues in Pack Doctor before building'}
              </p>
            )}
            {canBuild && !meetsRecommended && (
              <p className="text-amber-400 text-sm mt-2 text-center">
                Ready to build! Some actions are below the recommended count.
              </p>
            )}
            {errorMsg && <p className="text-red-400 text-sm mt-2 text-center">{errorMsg}</p>}
          </>
        )}
      </div>
    </div>
  );
}
