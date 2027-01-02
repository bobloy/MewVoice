import { useState, useEffect } from 'react';
import Shell from '@/components/layout/Shell';
import type { Panel } from '@/components/layout/Sidebar';
import InstalledPacksPanel from '@/components/panels/InstalledPacksPanel';
import CommunityLibraryPanel from '@/components/panels/CommunityLibraryPanel';
import BasePacksPanel from '@/components/panels/BasePacksPanel';
import VoiceRegistrationPanel from '@/components/panels/VoiceRegistrationPanel';
import SettingsPanel from '@/components/panels/SettingsPanel';
import { useAppState } from '@/hooks/useAppState';

function App() {
  const [activePanel, setActivePanel] = useState<Panel>('packs');
  const app = useAppState();
  const { state, loading, patchDirty, regeneratePatch, scanPacks } = app;

  // Don't show dirty indicator when auto-sync will handle it
  const showDirty = patchDirty && !state.autoSync;

  // Auto-sync: regenerate patch whenever packs change (if enabled and game is not running)
  useEffect(() => {
    if (state.autoSync && patchDirty && state.mewtatorModRoot && !app.gameRunning) {
      regeneratePatch();
    }
  }, [state.autoSync, patchDirty, state.mewtatorModRoot, app.gameRunning, regeneratePatch]);

  // Auto-scan packs when mod root changes
  useEffect(() => {
    if (state.mewtatorModRoot && !loading) {
      scanPacks();
    }
  }, [state.mewtatorModRoot, loading, scanPacks]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <p className="text-mew-muted">Loading...</p>
      </div>
    );
  }

  return (
    <Shell
      activePanel={activePanel}
      onNavigate={setActivePanel}
      patchDirty={showDirty}
      gameRunning={app.gameRunning}
      onRecheckGame={app.refreshGameRunning}
      statusNotice={app.statusNotice}
      onClearStatusNotice={app.clearStatusNotice}
      error={app.error}
      onClearError={app.clearError}
    >
      {activePanel === 'packs' && (
        <InstalledPacksPanel
          packs={state.packs}
          modRoot={state.mewtatorModRoot}
          profiles={state.profiles}
          activeProfileId={state.activeProfileId}
          onSaveProfile={app.saveProfile}
          onApplyProfile={app.applyProfile}
          onDeleteProfile={app.deleteProfile}
          onToggle={app.togglePack}
          onSetFrequency={app.setFrequency}
          onImport={app.importZip}
          onUninstall={app.uninstallPack}
          onDiagnosePack={app.diagnosePackAudio}
          onScan={scanPacks}
          onOpenSettings={() => setActivePanel('settings')}
          patchDirty={showDirty}
        />
      )}
      {activePanel === 'library' && (
        <CommunityLibraryPanel
          modRoot={state.mewtatorModRoot}
          installedPackIds={state.packs.map((pack) => pack.id)}
          onInstallPack={app.installPublishedPack}
          onOpenSettings={() => setActivePanel('settings')}
        />
      )}
      {activePanel === 'base-packs' && (
        <BasePacksPanel
          mutedBasePacks={state.mutedBasePacks}
          onToggleMute={app.toggleMuteBasePack}
        />
      )}
      {activePanel === 'registration' && (
        <VoiceRegistrationPanel
          packs={state.packs}
          mutedBasePacks={state.mutedBasePacks}
          modRoot={state.mewtatorModRoot}
          patchDirty={showDirty}
          gameRunning={app.gameRunning}
          isRestoringVanilla={app.isRestoringVanilla}
          onRegenerate={regeneratePatch}
          onRestoreVanilla={app.restoreVanillaVoices}
          onSetFrequency={app.setFrequency}
          onOpenSettings={() => setActivePanel('settings')}
        />
      )}
      {activePanel === 'settings' && (
        <SettingsPanel
          modRoot={state.mewtatorModRoot}
          autoSync={state.autoSync}
          emoteManifestEnabled={state.emoteManifestEnabled}
          gameRunning={app.gameRunning}
          isRestoringVanilla={app.isRestoringVanilla}
          onSetModRoot={app.setModRoot}
          onSetAutoSync={app.setAutoSync}
          onSetEmoteManifestEnabled={app.setEmoteManifestEnabled}
          onRestoreVanilla={app.restoreVanillaVoices}
          onScan={scanPacks}
        />
      )}
    </Shell>
  );
}

export default App;
