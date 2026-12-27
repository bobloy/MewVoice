import { useState, useEffect } from 'react';
import Shell from '@/components/layout/Shell';
import type { Panel } from '@/components/layout/Sidebar';
import InstalledPacksPanel from '@/components/panels/InstalledPacksPanel';
import CommunityLibraryPanel from '@/components/panels/CommunityLibraryPanel';
import PlaygroundPanel, { type DesktopPlaygroundSelection } from '@/components/panels/PlaygroundPanel';
import BasePacksPanel from '@/components/panels/BasePacksPanel';
import VoiceRegistrationPanel from '@/components/panels/VoiceRegistrationPanel';
import SettingsPanel from '@/components/panels/SettingsPanel';
import { useAppState } from '@/hooks/useAppState';
import type { CommunityPackMeta } from '@/types/library';

function App() {
  const [activePanel, setActivePanel] = useState<Panel>('packs');
  const [playgroundSelection, setPlaygroundSelection] = useState<DesktopPlaygroundSelection>({
    kind: 'demo',
  });
  const app = useAppState();
  const { state, loading, patchDirty, regeneratePatch, scanPacks } = app;

  const openInstalledInPlayground = (packId: string) => {
    setPlaygroundSelection({ kind: 'installed', packId });
    setActivePanel('playground');
  };

  const openCommunityInPlayground = (pack: CommunityPackMeta) => {
    setPlaygroundSelection({ kind: 'community', pack });
    setActivePanel('playground');
  };

  const handleNavigate = (panel: Panel) => {
    if (panel === 'playground' && playgroundSelection.kind === 'demo' && state.mewtatorModRoot) {
      const firstCustom = state.packs.find((p) => !p.isBasePack);
      if (firstCustom) {
        setPlaygroundSelection({ kind: 'installed', packId: firstCustom.id });
      }
    }
    setActivePanel(panel);
  };

  // Don't show dirty indicator when auto-sync will handle it
  const showDirty = patchDirty && !state.autoSync;

  // Auto-sync: regenerate patch whenever packs change (if enabled)
  useEffect(() => {
    if (state.autoSync && patchDirty && state.mewtatorModRoot) {
      regeneratePatch();
    }
  }, [state.autoSync, patchDirty, state.mewtatorModRoot, regeneratePatch]);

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
      onNavigate={handleNavigate}
      patchDirty={showDirty}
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
          onScan={scanPacks}
          onOpenSettings={() => setActivePanel('settings')}
          onOpenPlayground={openInstalledInPlayground}
          patchDirty={showDirty}
        />
      )}
      {activePanel === 'library' && (
        <CommunityLibraryPanel
          modRoot={state.mewtatorModRoot}
          installedPackIds={state.packs.map((pack) => pack.id)}
          onInstallPack={app.installPublishedPack}
          onOpenSettings={() => setActivePanel('settings')}
          onOpenPlayground={openCommunityInPlayground}
        />
      )}
      {activePanel === 'playground' && (
        <PlaygroundPanel
          packs={state.packs}
          modRoot={state.mewtatorModRoot}
          selection={playgroundSelection}
          onSelect={setPlaygroundSelection}
          onOpenSettings={() => setActivePanel('settings')}
          onOpenLibrary={() => setActivePanel('library')}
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
          onRegenerate={regeneratePatch}
          onSetFrequency={app.setFrequency}
          onOpenSettings={() => setActivePanel('settings')}
        />
      )}
      {activePanel === 'settings' && (
        <SettingsPanel
          modRoot={state.mewtatorModRoot}
          autoSync={state.autoSync}
          onSetModRoot={app.setModRoot}
          onSetAutoSync={app.setAutoSync}
          onScan={scanPacks}
        />
      )}
    </Shell>
  );
}

export default App;
