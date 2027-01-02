import { useCallback, useEffect, useRef, useState } from 'react';
import type { InstalledVoicePack, VoiceProfile } from '@/types/manager';
import * as cmd from '@/lib/commands';
import { MEWTATOR_URL, MEWVOICE_URL, openExternalUrl } from '@/lib/externalLinks';

interface InstalledPacksPanelProps {
  packs: InstalledVoicePack[];
  modRoot: string | null;
  profiles?: VoiceProfile[];
  activeProfileId?: string | null;
  onSaveProfile?: (name: string) => void;
  onApplyProfile?: (profileId: string) => void;
  onDeleteProfile?: (profileId: string) => void;
  onToggle: (packId: string) => void;
  onSetFrequency: (packId: string, freq: number) => void;
  onImport: (zipPath: string) => void;
  onUninstall: (packId: string) => void;
  onDiagnosePack?: (packId: string) => void;
  onScan: () => void;
  onOpenSettings?: () => void;
  patchDirty: boolean;
}

export default function InstalledPacksPanel({
  packs,
  modRoot,
  profiles = [],
  activeProfileId = null,
  onSaveProfile,
  onApplyProfile,
  onDeleteProfile,
  onToggle,
  onSetFrequency,
  onImport,
  onUninstall,
  onDiagnosePack,
  onScan,
  onOpenSettings,
  patchDirty,
}: InstalledPacksPanelProps) {
  const [showOpenFallbackModal, setShowOpenFallbackModal] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [mewtatorOpenFailed, setMewtatorOpenFailed] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [playingPackId, setPlayingPackId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setPlayingPackId(null);
  }, []);

  useEffect(() => () => stopPreview(), [stopPreview]);

  const handlePreview = useCallback(async (pack: InstalledVoicePack) => {
    if (!modRoot) return;
    if (playingPackId === pack.id) {
      stopPreview();
      return;
    }
    stopPreview();
    try {
      const clip = await cmd.readPackPreviewClip(modRoot, pack.folderName);
      const binary = atob(clip.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: clip.mimeType }));
      blobUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      setPlayingPackId(pack.id);
      audio.onended = () => stopPreview();
      await audio.play();
    } catch (e) {
      console.error('Failed to preview local pack:', e);
      stopPreview();
    }
  }, [modRoot, playingPackId, stopPreview]);

  const copyMewVoiceUrl = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(MEWVOICE_URL);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  }, []);

  const showManualOpenFallback = useCallback(async () => {
    setShowOpenFallbackModal(true);
    setCopyStatus('idle');
    await copyMewVoiceUrl();
  }, [copyMewVoiceUrl]);

  const handleImport = async () => {
    try {
      let selected: string | null = null;
      if ('__TAURI_INTERNALS__' in window) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        selected = await open({
          multiple: false,
          filters: [{ name: 'Voice Pack', extensions: ['zip'] }],
        });
      } else {
        selected = window.prompt('Enter path to .zip file:');
      }
      if (selected) {
        onImport(selected);
      }
    } catch (e) {
      console.error('Import dialog error:', e);
    }
  };

  const handleOpenMewVoice = async () => {
    const opened = await openExternalUrl(MEWVOICE_URL);
    if (!opened) {
      await showManualOpenFallback();
    }
  };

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
      <div className="flex-shrink-0 flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-semibold">Installed Voice Packs</h2>
          <p className="text-sm text-mew-muted mt-1">
            {packs.length} pack{packs.length !== 1 ? 's' : ''} installed
            {patchDirty && (
              <span className="text-mew-accent ml-2">
                (patch out of sync)
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleOpenMewVoice}
            className="px-3 py-1.5 text-sm bg-mew-surface border border-mew-highlight/50 rounded hover:bg-mew-highlight/30 transition-colors"
          >
            Download More Voices
          </button>
          <button
            onClick={onScan}
            className="px-3 py-1.5 text-sm bg-mew-surface border border-mew-highlight/50 rounded hover:bg-mew-highlight/30 transition-colors"
          >
            Rescan Folder
          </button>
          <button
            onClick={handleImport}
            className="px-3 py-1.5 text-sm bg-mew-accent text-white rounded hover:bg-mew-accent/80 transition-colors"
          >
            Import ZIP
          </button>
        </div>
      </div>

      {(onSaveProfile || profiles.length > 0) && (
        <div className="flex-shrink-0 flex flex-wrap items-center gap-2 mb-4 p-2.5 rounded-lg bg-mew-surface border border-mew-highlight/30">
          <span className="text-xs text-mew-muted font-medium">Profiles:</span>
          {profiles.length > 0 && onApplyProfile && (
            <select
              value={activeProfileId ?? ''}
              onChange={(e) => {
                if (e.target.value) onApplyProfile(e.target.value);
              }}
              className="px-2 py-1 text-xs bg-mew-bg border border-mew-highlight/50 rounded"
            >
              <option value="">Custom loadout</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {activeProfileId && onDeleteProfile && (
            <button
              onClick={() => onDeleteProfile(activeProfileId)}
              className="px-2 py-1 text-xs text-red-400/70 hover:text-red-400"
              title="Delete active profile"
            >
              Delete
            </button>
          )}
          {onSaveProfile && (
            <div className="flex items-center gap-1.5 ml-auto">
              <input
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="Profile name..."
                className="w-36 px-2 py-1 text-xs bg-mew-bg border border-mew-highlight/50 rounded"
              />
              <button
                onClick={() => {
                  if (!profileName.trim()) return;
                  onSaveProfile(profileName);
                  setProfileName('');
                }}
                disabled={!profileName.trim()}
                className="px-2.5 py-1 text-xs bg-mew-highlight/50 hover:bg-mew-accent hover:text-white rounded disabled:opacity-40"
              >
                Save Loadout
              </button>
            </div>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
      {packs.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-mew-highlight/30 rounded-lg">
          <p className="text-mew-muted">No voice packs found</p>
          <p className="text-sm text-mew-muted/60 mt-1">
            Import a .zip from MewVoice or click "Rescan Folder" to detect existing packs.
          </p>
          <button
            onClick={handleOpenMewVoice}
            className="inline-block mt-4 px-4 py-2 text-sm bg-mew-accent text-white rounded hover:bg-mew-accent/80 transition-colors"
          >
            Download More Voices
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {packs.map((pack) => (
            <PackRow
              key={pack.id}
              pack={pack}
              isPlaying={playingPackId === pack.id}
              onPreview={() => handlePreview(pack)}
              onToggle={() => onToggle(pack.id)}
              onSetFrequency={(f) => onSetFrequency(pack.id, f)}
              onUninstall={() => onUninstall(pack.id)}
              onDiagnose={onDiagnosePack ? () => onDiagnosePack(pack.id) : undefined}
            />
          ))}
        </div>
      )}
      </div>

      {showOpenFallbackModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-lg border border-mew-highlight/40 bg-mew-surface p-5">
            <h3 className="text-lg font-semibold mb-2">Open MewVoice manually</h3>
            <p className="text-sm text-mew-muted mb-3">
              Couldn't open your browser automatically. Copy the link below:
            </p>
            <div className="flex gap-2 mb-2">
              <input
                readOnly
                value={MEWVOICE_URL}
                className="flex-1 px-3 py-2 text-sm bg-mew-bg border border-mew-highlight/50 rounded"
              />
              <button
                onClick={copyMewVoiceUrl}
                className="px-3 py-2 text-sm bg-mew-accent text-white rounded hover:bg-mew-accent/80 transition-colors"
              >
                Copy Link
              </button>
            </div>
            {copyStatus === 'copied' && (
              <p className="text-xs text-mew-sage mb-3">Link copied to clipboard.</p>
            )}
            {copyStatus === 'failed' && (
              <p className="text-xs text-red-300 mb-3">Copy failed. Select and copy the URL manually.</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowOpenFallbackModal(false)}
                className="px-3 py-2 text-sm bg-mew-bg border border-mew-highlight/50 rounded hover:bg-mew-highlight/20 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function PackRow({
  pack,
  isPlaying,
  onPreview,
  onToggle,
  onSetFrequency,
  onUninstall,
  onDiagnose,
}: {
  pack: InstalledVoicePack;
  isPlaying: boolean;
  onPreview: () => void;
  onToggle: () => void;
  onSetFrequency: (freq: number) => void;
  onUninstall: () => void;
  onDiagnose?: () => void;
}) {
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const totalClips = pack.clipCounts
    ? Object.values(pack.clipCounts).reduce((sum, n) => sum + n, 0)
    : 0;

  return (
    <div
      className={`flex items-start gap-4 p-4 rounded-lg border transition-colors ${
        pack.isEnabled
          ? 'bg-mew-surface border-mew-highlight/40'
          : 'bg-mew-surface/50 border-mew-highlight/20 opacity-60'
      }`}
    >
      {/* Toggle */}
      <button
        onClick={onToggle}
        className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 mt-1 ${
          pack.isEnabled ? 'bg-mew-accent' : 'bg-mew-surface'
        }`}
      >
        <span
          className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
            pack.isEnabled ? 'left-5' : 'left-0.5'
          }`}
        />
      </button>

      {/* Pack info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium truncate">{pack.name}</span>
          <span className="text-xs px-1.5 py-0.5 rounded bg-mew-highlight/40 text-mew-muted flex-shrink-0">
            {pack.gender === 'female' ? 'F' : 'M'}
          </span>
          {pack.isBasePack && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-mew-sage/30 text-mew-sage flex-shrink-0">
              Base
            </span>
          )}
        </div>
        {pack.author && (
          <p className="text-sm text-mew-muted mt-0.5">
            by {pack.author}
          </p>
        )}
        {pack.description && (
          <p className="text-xs text-mew-muted/70 mt-1 line-clamp-2">
            {pack.description}
          </p>
        )}
        <div className="flex items-center gap-3 mt-1.5 text-xs text-mew-muted/60">
          {totalClips > 0 && (
            <span>{totalClips} clip{totalClips !== 1 ? 's' : ''}</span>
          )}
          <span className="text-mew-muted/40">{pack.folderName}</span>
        </div>
        {pack.packDoctorWarnings && pack.packDoctorWarnings.length > 0 && (
          <div
            role="note"
            className="mt-2 rounded border border-amber-600/40 bg-amber-900/20 px-2.5 py-1.5 text-xs text-amber-200 space-y-0.5"
          >
            <p className="font-medium text-amber-100">Pack Doctor Audio Check</p>
            {pack.packDoctorWarnings.map((warning, idx) => (
              <p key={idx} className="leading-snug">
                • {warning}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Preview local clip & on-demand Pack Doctor check */}
      {!pack.isBasePack && (
        <div className="flex items-center gap-1.5 flex-shrink-0 mt-1">
          <button
            onClick={onPreview}
            className={`px-2 py-1 text-xs rounded border transition-colors ${
              isPlaying
                ? 'bg-mew-accent text-white border-mew-accent'
                : 'border-mew-highlight/50 text-mew-muted hover:text-mew-text hover:bg-mew-highlight/20'
            }`}
            title="Preview a clip from this pack"
          >
            {isPlaying ? 'Stop' : 'Preview'}
          </button>
          {onDiagnose && (
            <button
              type="button"
              onClick={onDiagnose}
              className="px-2 py-1 text-xs rounded border border-mew-highlight/50 text-mew-muted hover:text-mew-text hover:bg-mew-highlight/20 transition-colors"
              title="Run Pack Doctor loudness and peak-clipping check on this pack's WAV files"
            >
              Check Audio
            </button>
          )}
        </div>
      )}

      {/* Frequency */}
      <div className="flex items-center gap-1.5 flex-shrink-0 mt-1">
        <label className="text-xs text-mew-muted">Weight:</label>
        <input
          type="number"
          min={0}
          max={99}
          value={pack.frequency}
          onChange={(e) => onSetFrequency(parseInt(e.target.value) || 0)}
          className="w-12 px-1.5 py-0.5 text-sm text-center bg-mew-bg border border-mew-highlight/50 rounded"
          disabled={!pack.isEnabled}
        />
      </div>

      {/* Uninstall */}
      {!pack.isBasePack && (
        confirmUninstall ? (
          <div className="flex flex-col items-end gap-1.5 flex-shrink-0 mt-1">
            <p className="text-xs text-mew-muted">Also delete from disk?</p>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setConfirmUninstall(false)}
                className="px-2 py-1 text-xs rounded border border-mew-highlight/50 text-mew-muted hover:text-mew-text hover:bg-mew-highlight/20 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setConfirmUninstall(false);
                  onUninstall();
                }}
                className="px-2 py-1 text-xs rounded border border-red-400/50 text-red-300 hover:text-red-200 hover:bg-red-900/20 transition-colors"
              >
                Delete
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setConfirmUninstall(true)}
            className="text-red-400/60 hover:text-red-400 text-sm px-1 flex-shrink-0 mt-1"
            title="Remove pack"
          >
            Remove
          </button>
        )
      )}
    </div>
  );
}
