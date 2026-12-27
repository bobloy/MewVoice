import { useState, useCallback, useEffect } from 'react';
import { useAudioRecorder } from '@/hooks/useAudioRecorder';
import {
  VoiceAction,
  AudioClip,
  VOICE_ACTIONS,
  ACTION_DESCRIPTIONS,
  ACTION_RECOMMENDED_CLIPS,
  CORE_ACTIONS,
  AUDIO_REQUIREMENTS,
} from '@/types/voicepack';
import { validateAudioClip, generateClipId, getAudioDuration } from '@/lib/audio';
import { playWithRandomPitch } from '@/lib/pitchPreview';
import { LiveWaveform } from '@/components/recorder/LiveWaveform';
import { TrimModal } from '@/components/recorder/TrimModal';
import { SingFallbackDisplay } from '@/components/recorder/SingFallbackDisplay';
import { Popover } from '@/components/ui/Popover';

interface ActionRecorderProps {
  action: VoiceAction;
  clips: AudioClip[];
  /** Total clips across all actions in the pack */
  totalClips?: number;
  /** Normal clips passed to the Sing section for fallback display */
  normalClips?: AudioClip[];
  onAddClip: (clip: AudioClip) => void;
  onRemoveClip: (clipId: string) => void;
  onUpdateClip: (clip: AudioClip) => void;
  onMoveClip: (clipId: string, toAction: VoiceAction) => void;
  onCopyClip: (clipId: string, toAction: VoiceAction, fromAction?: VoiceAction) => void;
}

export function ActionRecorder({ action, clips, totalClips, normalClips, onAddClip, onRemoveClip, onUpdateClip, onMoveClip, onCopyClip }: ActionRecorderProps) {
  const {
    isRecording,
    stream,
    audioBlob,
    duration,
    elapsed,
    prepare,
    startRecording,
    stopRecording,
    clearRecording,
    isPreparing,
    error,
  } = useAudioRecorder();
  const [isUploading, setIsUploading] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [trimmingClip, setTrimmingClip] = useState<AudioClip | null>(null);
  const info = ACTION_RECOMMENDED_CLIPS[action];
  const isCore = CORE_ACTIONS.includes(action);
  const meetsRecommended = clips.length >= info.recommended;
  const meetsMinimum = clips.length >= info.gameMin;

  // Green: recommended reached, Amber: below recommended, Red: below minimum on required
  const badgeClass = meetsRecommended
    ? 'bg-green-900/40 text-green-400'
    : !meetsMinimum && isCore
      ? 'bg-red-900/40 text-red-400'
      : 'bg-amber-900/40 text-amber-400';

  const handleRecordClick = async () => {
    if (isRecording) {
      stopRecording();
      return;
    }

    if (clips.length >= AUDIO_REQUIREMENTS.maxClipsPerAction) {
      setInlineError(`Maximum of ${AUDIO_REQUIREMENTS.maxClipsPerAction} clips per action reached.`);
      return;
    }
    if (totalClips !== undefined && totalClips >= AUDIO_REQUIREMENTS.maxTotalClips) {
      setInlineError(`Maximum of ${AUDIO_REQUIREMENTS.maxTotalClips} clips per pack reached.`);
      return;
    }

    setInlineError(null);
    const s = await prepare();
    if (s) {
      startRecording(s);
    }
  };

  // Auto-keep: when a recording finishes, save it immediately
  useEffect(() => {
    if (!audioBlob || isRecording) return;

    const atActionCap = clips.length >= AUDIO_REQUIREMENTS.maxClipsPerAction;
    const atTotalCap = totalClips !== undefined && totalClips >= AUDIO_REQUIREMENTS.maxTotalClips;
    if (atActionCap || atTotalCap || audioBlob.size > AUDIO_REQUIREMENTS.maxClipBytes) {
      clearRecording();
      return;
    }

    const clipUrl = URL.createObjectURL(audioBlob);
    const validation = validateAudioClip(audioBlob, duration, action);

    const clip: AudioClip = {
      id: generateClipId(),
      action,
      blob: audioBlob,
      url: clipUrl,
      duration,
      fileName: `${action.toLowerCase()}_${Date.now()}.webm`,
      isValid: validation.valid,
      validationErrors: validation.errors,
      validationWarnings: validation.warnings,
    };

    onAddClip(clip);
    clearRecording();
  }, [audioBlob, isRecording, duration, action, clips.length, totalClips, onAddClip, clearRecording]);

  const handleSaveTrim = (updatedClip: AudioClip) => {
    onUpdateClip(updatedClip);
    setTrimmingClip(null);
  };

  const handleFileUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files) return;
      setIsUploading(true);
      setInlineError(null);

      let remainingAction = AUDIO_REQUIREMENTS.maxClipsPerAction - clips.length;
      let remainingTotal =
        totalClips !== undefined ? AUDIO_REQUIREMENTS.maxTotalClips - totalClips : Infinity;
      const rejections: string[] = [];

      for (const file of Array.from(files)) {
        if (remainingAction <= 0) {
          rejections.push(
            `Maximum of ${AUDIO_REQUIREMENTS.maxClipsPerAction} clips per action reached.`,
          );
          break;
        }
        if (remainingTotal <= 0) {
          rejections.push(
            `Maximum of ${AUDIO_REQUIREMENTS.maxTotalClips} clips per pack reached.`,
          );
          break;
        }
        if (file.size > AUDIO_REQUIREMENTS.maxClipBytes) {
          const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
          rejections.push(`${file.name} is ${sizeMB}MB (max 5MB).`);
          continue;
        }

        const blob = file as Blob;
        const dur = await getAudioDuration(blob).catch(() => 0);
        const validation = validateAudioClip(blob, dur, action);
        const url = URL.createObjectURL(blob);

        const clip: AudioClip = {
          id: generateClipId(),
          action,
          blob,
          url,
          duration: dur,
          fileName: file.name,
          isValid: validation.valid,
          validationErrors: validation.errors,
          validationWarnings: validation.warnings,
        };
        onAddClip(clip);
        remainingAction -= 1;
        remainingTotal -= 1;
      }

      if (rejections.length > 0) {
        setInlineError(rejections.join(' '));
      }

      setIsUploading(false);
      e.target.value = '';
    },
    [action, clips.length, totalClips, onAddClip]
  );

  const handlePitchPreview = useCallback((blob: Blob) => {
    setInlineError(null);
    playWithRandomPitch(blob).catch((err) => {
      setInlineError(err instanceof Error ? err.message : 'Failed to play audio preview.');
    });
  }, []);

  const recordingLimit = AUDIO_REQUIREMENTS.recordingLimitSec;

  return (
    <div className="bg-mew-surface rounded-xl p-5 border border-mew-border/30">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-lg font-bold text-mew-accent">{action}</h3>
        <span className={`text-sm px-2 py-0.5 rounded-full ${badgeClass}`}>
          {clips.length} / {info.recommended} rec
        </span>
      </div>
      <p className="text-mew-muted text-sm mb-4">
        {ACTION_DESCRIPTIONS[action]}
      </p>

      {/* Existing clips */}
      {clips.length > 0 && (
        <div className="space-y-2 mb-4">
          {clips.map((clip, idx) => (
            <div
              key={clip.id}
              className={`flex items-center gap-2 p-2 rounded-lg ${clip.isValid ? 'bg-mew-bg/50' : 'bg-red-900/20 border border-red-800/30'
                }`}
            >
              <span className="text-mew-muted text-xs w-6">#{idx + 1}</span>
              <audio src={clip.url} controls className="h-8 flex-1" />
              <span className="text-xs text-mew-muted">{clip.duration.toFixed(1)}s</span>
              <button
                onClick={() => setTrimmingClip(clip)}
                className="text-mew-muted hover:text-mew-accent text-sm px-1.5 py-0.5 rounded hover:bg-mew-highlight/30 transition-colors"
                title="Edit / Trim"
              >
                ✂️
              </button>
              <button
                onClick={() => handlePitchPreview(clip.blob)}
                className="text-mew-muted hover:text-mew-accent text-sm px-1.5 py-0.5 rounded hover:bg-mew-highlight/30 transition-colors"
                title="Preview with random pitch (simulates in-game sound)"
              >
                🎲
              </button>

              <Popover
                triggerLabel="➔"
                triggerTitle="Move or copy to another category"
                triggerClassName="text-sm px-1.5 py-0.5 rounded transition-colors text-mew-muted hover:text-mew-accent hover:bg-mew-highlight/30"
                activeTriggerClassName="text-sm px-1.5 py-0.5 rounded transition-colors text-mew-accent bg-mew-highlight/30"
                panelClassName="w-40 max-h-64 overflow-y-auto"
              >
                {(close) => (
                  <>
                    <div className="px-3 py-1.5 text-[10px] font-semibold text-mew-muted/60 uppercase tracking-wider border-b border-mew-border/20">
                      Move to
                    </div>
                    {VOICE_ACTIONS.filter((a) => a !== action).map((targetAction) => (
                      <button
                        key={`move-${targetAction}`}
                        role="menuitem"
                        onClick={() => {
                          onMoveClip(clip.id, targetAction);
                          close();
                        }}
                        className="block w-full text-left px-3 py-1.5 text-xs text-mew-text hover:bg-mew-accent/20"
                      >
                        {targetAction}
                      </button>
                    ))}
                    <div className="px-3 py-1.5 text-[10px] font-semibold text-mew-muted/60 uppercase tracking-wider border-t border-b border-mew-border/20">
                      Copy to
                    </div>
                    {VOICE_ACTIONS.filter((a) => a !== action).map((targetAction) => (
                      <button
                        key={`copy-${targetAction}`}
                        role="menuitem"
                        onClick={() => {
                          onCopyClip(clip.id, targetAction);
                          close();
                        }}
                        className="block w-full text-left px-3 py-1.5 text-xs text-mew-text hover:bg-mew-accent/20 last:rounded-b-lg"
                      >
                        {targetAction}
                      </button>
                    ))}
                  </>
                )}
              </Popover>

              {!clip.isValid ? (
                <span className="text-xs text-red-400">{clip.validationErrors[0]}</span>
              ) : clip.validationWarnings.length > 0 ? (
                <span className="text-xs text-amber-400">{clip.validationWarnings[0]}</span>
              ) : null}
              <button
                onClick={() => onRemoveClip(clip.id)}
                className="text-red-400 hover:text-red-300 text-sm px-2"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Sing fallback indicator: show which Normal clip the game will use */}
      {action === 'Sing' && clips.length === 0 && normalClips && normalClips.length > 0 && (
        <SingFallbackDisplay normalClips={normalClips} onCopyToSing={onCopyClip} />
      )}

      {/* Record / Upload controls */}
      <div className="flex flex-col gap-3">
        {/* Record + Stop share the same position; Upload hides while recording */}
        <div className="flex gap-3">
          <button
            onClick={handleRecordClick}
            disabled={isPreparing}
            className={`flex-1 py-2 px-4 rounded-lg font-medium transition-all ${isRecording
              ? 'bg-mew-highlight hover:brightness-125 text-mew-text'
              : 'bg-mew-accent hover:brightness-125 text-white disabled:opacity-50'
              }`}
          >
            {isRecording ? 'Stop' : isPreparing ? 'Preparing Mic...' : 'Record'}
          </button>
          {!isRecording && (
            <label className="flex-1 bg-mew-highlight hover:brightness-125 text-mew-text py-2 px-4 rounded-lg font-medium text-center cursor-pointer transition-all">
              Upload
              <input
                type="file"
                accept="audio/*"
                multiple
                onChange={handleFileUpload}
                className="hidden"
                disabled={isUploading}
              />
            </label>
          )}
        </div>

        {/* Waveform + timer (visible while recording) */}
        {isRecording && (
          <div className="bg-mew-bg/60 rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-mew-accent animate-pulse" />
                <span className="text-sm font-medium text-mew-accent">Recording</span>
              </div>
              <span className="text-sm font-mono text-mew-text">
                {elapsed.toFixed(1)}s
                <span className="text-mew-muted"> / {recordingLimit}s</span>
              </span>
            </div>

            {/* Time progress bar */}
            <div className="w-full bg-mew-highlight/40 rounded-full h-1.5 mb-3">
              <div
                className="h-1.5 rounded-full bg-mew-accent transition-all duration-100"
                style={{ width: `${Math.min(100, (elapsed / recordingLimit) * 100)}%` }}
              />
            </div>

            {/* Live waveform visualizer */}
            {stream && <LiveWaveform stream={stream} />}
          </div>
        )}
      </div>

      {(error || inlineError) && (
        <p role="alert" className="text-red-400 text-sm mt-2">
          {error || inlineError}
        </p>
      )}

      {trimmingClip && (
        <TrimModal
          key={trimmingClip.id}
          clip={trimmingClip}
          onSave={handleSaveTrim}
          onClose={() => setTrimmingClip(null)}
        />
      )}
    </div>
  );
}
