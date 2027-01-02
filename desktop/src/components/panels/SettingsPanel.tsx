import * as cmd from '@/lib/commands';
import { MEWTATOR_URL, openExternalUrl } from '@/lib/externalLinks';
import { APP_VERSION } from '@/lib/version';
import { useState } from 'react';

interface SettingsPanelProps {
  modRoot: string | null;
  autoSync: boolean;
  emoteManifestEnabled?: boolean;
  gameRunning?: boolean;
  isRestoringVanilla?: boolean;
  onSetModRoot: (path: string | null) => void;
  onSetAutoSync: (enabled: boolean) => void;
  onSetEmoteManifestEnabled?: (enabled: boolean) => void;
  onRestoreVanilla?: () => void;
  onScan: () => void;
}

export default function SettingsPanel({
  modRoot,
  autoSync,
  emoteManifestEnabled = true,
  gameRunning = false,
  isRestoringVanilla = false,
  onSetModRoot,
  onSetAutoSync,
  onSetEmoteManifestEnabled,
  onRestoreVanilla,
  onScan,
}: SettingsPanelProps) {
  const [updateStatus, setUpdateStatus] = useState<string>('');
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isDownloadingUpdate, setIsDownloadingUpdate] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<Awaited<ReturnType<typeof import('@tauri-apps/plugin-updater')['check']>>>(null);
  const [updateReadyToRestart, setUpdateReadyToRestart] = useState(false);
  const [detectedPaths, setDetectedPaths] = useState<string[] | null>(null);
  const [isDetecting, setIsDetecting] = useState(false);
  const [mewtatorOpenFailed, setMewtatorOpenFailed] = useState(false);

  const handleOpenMewtator = async () => {
    const opened = await openExternalUrl(MEWTATOR_URL);
    setMewtatorOpenFailed(!opened);
  };

  const handleAutoDetect = async () => {
    setIsDetecting(true);
    try {
      const found = await cmd.detectModPaths();
      setDetectedPaths(found);
      if (found.length === 1) {
        onSetModRoot(found[0]);
        onScan();
      }
    } catch (err) {
      console.error('Auto-detect failed:', err);
      setDetectedPaths([]);
    } finally {
      setIsDetecting(false);
    }
  };

  const handleCheckUpdate = async () => {
    // Check if running in Tauri (not plain browser)
    if (!('__TAURI_INTERNALS__' in window)) {
      setUpdateStatus('Updates require the desktop app');
      return;
    }

    try {
      setIsCheckingUpdate(true);
      setPendingUpdate(null);
      setUpdateReadyToRestart(false);
      setDownloadProgress(null);
      setUpdateStatus('Checking for updates...');

      // Lazy-load Tauri plugins to avoid issues in browser mode
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();

      if (update) {
        setPendingUpdate(update);
        setUpdateStatus(`Update available: v${update.version}`);
      } else {
        setUpdateStatus('App is up to date.');
      }
    } catch (err) {
      console.error('Update failed:', err);
      setUpdateStatus('Failed to check for updates.');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!pendingUpdate) return;
    try {
      setIsDownloadingUpdate(true);
      setDownloadProgress(0);
      setUpdateStatus(`Downloading v${pendingUpdate.version}...`);
      let downloaded = 0;
      let contentLength = 0;

      await pendingUpdate.downloadAndInstall((event) => {
        switch (event.event) {
          case 'Started':
            contentLength = event.data.contentLength || 0;
            setDownloadProgress(0);
            setUpdateStatus('Downloading update...');
            break;
          case 'Progress':
            downloaded += event.data.chunkLength;
            if (contentLength > 0) {
              const percent = Math.round((downloaded / contentLength) * 100);
              setDownloadProgress(percent);
              setUpdateStatus(`Downloading update (${percent}%)...`);
            }
            break;
          case 'Finished':
            setDownloadProgress(100);
            setUpdateStatus('Update downloaded and installed. Restart to apply.');
            break;
        }
      });

      setUpdateReadyToRestart(true);
      setPendingUpdate(null);
    } catch (err) {
      console.error('Update install failed:', err);
      setUpdateStatus('Failed to download/install update.');
    } finally {
      setIsDownloadingUpdate(false);
    }
  };

  const handleRestartToApplyUpdate = async () => {
    try {
      const { relaunch } = await import('@tauri-apps/plugin-process');
      setUpdateStatus('Restarting to apply update...');
      await relaunch();
    } catch (err) {
      console.error('Failed to restart:', err);
      setUpdateStatus('Update is installed, but restart failed. Please restart the app manually.');
    }
  };

  const handleBrowse = async () => {
    const selected = await cmd.pickFolder();
    if (selected) {
      onSetModRoot(selected);
      onScan();
    }
  };

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <h2 className="flex-shrink-0 text-xl font-semibold mb-6">Settings</h2>

      <div className="flex-1 min-h-0 overflow-y-auto max-w-lg">

      {/* Mod root path */}
      <div className="mb-6">
        <label className="block text-sm font-medium text-mew-muted mb-2">
          Mod Root Folder (Mewtator or Mewgenics v1.2+)
        </label>
        <p className="text-xs text-mew-muted/60 mb-3">
          Your Mewtator mods directory (e.g., .../Mewtator/mods/) or your Mewgenics
          game mods folder on v1.2+. MewVoice writes to a MewVoice subfolder with
          description.json and modinfo.gon automatically.
        </p>
        {!modRoot && (
          <p className="text-xs text-mew-muted/70 mb-3">
            Don't have Mewtator yet?{' '}
            <button
              type="button"
              onClick={handleOpenMewtator}
              className="text-mew-accent hover:underline"
            >
              Download Mewtator
            </button>
          </p>
        )}
        <div className="flex gap-2 mb-2">
          <input
            type="text"
            value={modRoot ?? ''}
            readOnly
            placeholder="Not configured"
            className="flex-1 px-3 py-2 text-sm bg-mew-bg border border-mew-highlight/50 rounded selectable"
          />
          <button
            onClick={handleBrowse}
            className="px-3 py-2 text-sm bg-mew-surface border border-mew-highlight/50 rounded hover:bg-mew-highlight/30 transition-colors"
          >
            Browse
          </button>
          <button
            onClick={handleAutoDetect}
            disabled={isDetecting}
            className="px-3 py-2 text-sm bg-mew-surface border border-mew-highlight/50 rounded hover:bg-mew-highlight/30 transition-colors disabled:opacity-50"
          >
            {isDetecting ? 'Scanning...' : 'Auto-Detect'}
          </button>
        </div>
        {detectedPaths && (
          <div className="mb-2 text-xs">
            {detectedPaths.length === 0 ? (
              <p className="text-mew-muted/70">
                No Mewtator or Mewgenics mods folder found. Browse to pick one manually, or{' '}
                <button
                  type="button"
                  onClick={handleOpenMewtator}
                  className="text-mew-accent hover:underline"
                >
                  Download Mewtator
                </button>
                .
              </p>
            ) : (
              <div className="space-y-1">
                {detectedPaths.map((p) => (
                  <button
                    key={p}
                    onClick={() => {
                      onSetModRoot(p);
                      onScan();
                    }}
                    className="block w-full text-left px-2.5 py-1.5 rounded bg-mew-bg border border-mew-highlight/40 hover:border-mew-accent truncate"
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {mewtatorOpenFailed && (
          <p className="mb-2 text-xs text-amber-200">
            Couldn't open your browser. Download Mewtator here:{' '}
            <span className="selectable underline">{MEWTATOR_URL}</span>
          </p>
        )}
        <div className="flex gap-2">
          {modRoot && (
            <button
              onClick={() => onSetModRoot(null)}
              className="px-3 py-1.5 text-xs text-red-400/60 hover:text-red-400 transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Auto-sync toggle */}
      <div className="mb-6">
        <div className="flex items-center justify-between">
          <div>
            <label className="block text-sm font-medium text-mew-muted">
              Auto-Sync
            </label>
            <p className="text-xs text-mew-muted/60 mt-0.5">
              Automatically update the voice patch whenever you change packs or weights.
              When off, click Regenerate in Voice Patch.
            </p>
          </div>
          <button
            onClick={() => onSetAutoSync(!autoSync)}
            className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 ${autoSync ? 'bg-mew-accent' : 'bg-mew-surface'
              }`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${autoSync ? 'left-5' : 'left-0.5'
                }`}
            />
          </button>
        </div>
      </div>

      {/* Chat emote manifest toggle */}
      {onSetEmoteManifestEnabled && (
        <div className="mb-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <label className="block text-sm font-medium text-mew-muted">
                Chat Emote Manifest (<code className="font-mono text-xs">emotes.json</code>)
              </label>
              <p className="text-xs text-mew-muted/60 mt-0.5">
                Export an optional pure-data <code className="font-mono">mewvoice.emotes.v1</code>{' '}
                manifest so compatible in-game chat mods can trigger voice emotes
                (<code className="font-mono">/meow</code>, <code className="font-mono">/purr</code>,{' '}
                <code className="font-mono">/hiss</code>, etc.) from your active packs.
              </p>
            </div>
            <button
              type="button"
              aria-label="Toggle Chat Emote Manifest"
              onClick={() => onSetEmoteManifestEnabled(!emoteManifestEnabled)}
              disabled={gameRunning}
              className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 disabled:opacity-50 ${
                emoteManifestEnabled ? 'bg-mew-accent' : 'bg-mew-surface'
              }`}
            >
              <span
                className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                  emoteManifestEnabled ? 'left-5' : 'left-0.5'
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* Vanilla voice rollback */}
      {onRestoreVanilla && (
        <div className="mb-6 pt-6 border-t border-mew-highlight/30">
          <h3 className="text-sm font-medium text-mew-muted mb-1">
            Vanilla Voice Rollback
          </h3>
          <p className="text-xs text-mew-muted/60 mb-3">
            Cleanly remove MewVoice&apos;s managed block from{' '}
            <code className="font-mono">catgen.gon.patch</code>, disable all custom
            packs, and unmute base game voices. Your installed pack files and any
            custom edits outside MewVoice&apos;s markers are preserved.
          </p>
          <button
            type="button"
            onClick={onRestoreVanilla}
            disabled={!modRoot || gameRunning || isRestoringVanilla}
            title={
              !modRoot
                ? 'Configure a mod folder first'
                : gameRunning
                  ? 'Close Mewgenics before restoring vanilla voices'
                  : undefined
            }
            className="px-3 py-1.5 text-xs font-medium rounded bg-mew-surface border border-mew-highlight/50 text-mew-text hover:bg-mew-highlight/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isRestoringVanilla ? 'Restoring...' : 'Restore Vanilla Voices'}
          </button>
        </div>
      )}

      {/* About */}
      <div className="pt-6 border-t border-mew-highlight/30">
        <h3 className="text-sm font-medium text-mew-muted mb-2">About</h3>
        <p className="text-xs text-mew-muted/60">
          MewVoice Desktop v{APP_VERSION}
        </p>
        <p className="text-xs text-mew-muted/60 mt-1 mb-4">
          This app generates a merged catgen.gon.patch inside the MewVoice mod folder.
          It never modifies base game files.
        </p>

        <div className="flex items-center gap-3">
          <button
            onClick={handleCheckUpdate}
            disabled={isCheckingUpdate || isDownloadingUpdate}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors ${isCheckingUpdate || isDownloadingUpdate
                ? 'bg-mew-highlight/50 text-mew-muted cursor-not-allowed'
                : 'bg-mew-surface border border-mew-highlight/50 text-mew-text hover:bg-mew-highlight/30'
              }`}
          >
            {isCheckingUpdate ? 'Checking...' : 'Check for Updates'}
          </button>
          {updateStatus && (
            <span className="text-xs text-mew-accent">{updateStatus}</span>
          )}
        </div>

        {pendingUpdate && (
          <div className="mt-3 p-3 text-xs rounded border border-mew-highlight/40 bg-mew-bg/50">
            <p className="text-mew-text font-medium mb-2">
              Update available: v{pendingUpdate.version}
            </p>
            {pendingUpdate.body && (
              <p className="text-mew-muted/80 mb-3 whitespace-pre-wrap">
                {pendingUpdate.body}
              </p>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={handleInstallUpdate}
                disabled={isDownloadingUpdate}
                className={`px-3 py-1.5 rounded transition-colors ${isDownloadingUpdate
                    ? 'bg-mew-highlight/50 text-mew-muted cursor-not-allowed'
                    : 'bg-mew-accent text-white hover:bg-mew-accent/80'
                  }`}
              >
                {isDownloadingUpdate ? 'Installing...' : 'Download and Install'}
              </button>
              <button
                onClick={() => {
                  setPendingUpdate(null);
                  setUpdateStatus('Update postponed.');
                }}
                disabled={isDownloadingUpdate}
                className="px-3 py-1.5 rounded border border-mew-highlight/50 text-mew-text hover:bg-mew-highlight/20 transition-colors"
              >
                Later
              </button>
              {downloadProgress !== null && isDownloadingUpdate && (
                <span className="text-mew-muted">{downloadProgress}%</span>
              )}
            </div>
          </div>
        )}

        {updateReadyToRestart && (
          <div className="mt-3 p-3 text-xs rounded border border-mew-highlight/40 bg-mew-bg/50">
            <p className="text-mew-text mb-2">
              Update installed. Restart to finish.
            </p>
            <button
              onClick={handleRestartToApplyUpdate}
              className="px-3 py-1.5 rounded bg-mew-accent text-white hover:bg-mew-accent/80 transition-colors"
            >
              Restart to Apply Update
            </button>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
