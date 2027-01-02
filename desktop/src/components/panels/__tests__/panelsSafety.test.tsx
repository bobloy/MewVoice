/// <reference types="vitest/globals" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Shell from '@/components/layout/Shell';
import InstalledPacksPanel from '../InstalledPacksPanel';
import SettingsPanel from '../SettingsPanel';
import VoiceRegistrationPanel from '../VoiceRegistrationPanel';
import CommunityLibraryPanel from '../CommunityLibraryPanel';
import type { InstalledVoicePack } from '@/types/manager';
import type { CommunityPackMeta } from '@/types/library';

const mockListCommunityPacks = vi.fn();

vi.mock('@/lib/commands', async () => {
  const actual = await vi.importActual<typeof import('@/lib/commands')>('@/lib/commands');
  return {
    ...actual,
    listCommunityPacks: (...args: unknown[]) => mockListCommunityPacks(...args),
    onPackDownloadProgress: () => Promise.resolve(() => {}),
  };
});

describe('Panel safety guards', () => {
  it('VoiceRegistrationPanel handles malformed pack state without crashing React', () => {
    const malformedPack: InstalledVoicePack = {
      id: 'bad id with spaces',
      name: 'Malformed Pack',
      folderName: 'bad id with spaces',
      gonFileName: 'bad.gon',
      author: 'Author',
      gender: 'male',
      description: '',
      isEnabled: true,
      frequency: 1,
      isBasePack: false,
      installedAt: '',
    };

    render(
      <VoiceRegistrationPanel
        packs={[malformedPack]}
        mutedBasePacks={[]}
        modRoot="C:\\mods"
        patchDirty={true}
        onRegenerate={() => {}}
        onSetFrequency={() => {}}
      />,
    );

    expect(screen.getByText(/Unable to build voice patch/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Regenerate Voice Patch' })).toBeDisabled();
  });

  it('CommunityLibraryPanel tolerates missing clipCounts and omits _t cache buster on preview', async () => {
    const audioUrls: string[] = [];
    class MockAudio {
      onended: (() => void) | null = null;
      constructor(url: string) {
        audioUrls.push(url);
      }
      play() {
        return Promise.resolve();
      }
      pause() {}
    }
    vi.stubGlobal('Audio', MockAudio);

    const remotePack = {
      id: 'community_pack_1',
      name: 'Community Cat',
      author: 'Author',
      gender: 'male',
      description: 'Desc',
      clipCounts: undefined as unknown as Record<string, number>,
      createdAt: '2026-01-01T00:00:00Z',
      downloads: 5,
      score: 10,
    } satisfies CommunityPackMeta;

    mockListCommunityPacks.mockResolvedValue({
      packs: [remotePack],
      total: 1,
      hasMore: false,
      nextCursor: null,
    });

    render(
      <CommunityLibraryPanel
        modRoot="C:\\mods"
        installedPackIds={[]}
        onInstallPack={async () => {}}
        onOpenSettings={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Community Cat')).toBeInTheDocument();
    });
    expect(screen.getByText('0 clips')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(audioUrls).toEqual(['/api/voicepacks/community_pack_1/preview']);

    vi.unstubAllGlobals();
  });

  it('CommunityLibraryPanel toggles reverse sort on second click and picks indexed preview clips', async () => {
    const audioUrls: string[] = [];
    class MockAudio {
      onended: (() => void) | null = null;
      constructor(url: string) {
        audioUrls.push(url);
      }
      play() {
        return Promise.resolve();
      }
      pause() {}
    }
    vi.stubGlobal('Audio', MockAudio);

    const remotePack: CommunityPackMeta = {
      id: 'indexed_pack_1',
      name: 'Indexed Cat',
      author: 'Author',
      gender: 'female',
      description: 'Desc',
      clipCounts: { Normal: 1 },
      createdAt: '2026-01-01T00:00:00Z',
      downloads: 42,
      score: 7,
    };

    mockListCommunityPacks.mockResolvedValue({
      packs: [remotePack],
      total: 1,
      hasMore: false,
      nextCursor: null,
    });

    render(
      <CommunityLibraryPanel
        modRoot="C:\\mods"
        installedPackIds={[]}
        onInstallPack={async () => {}}
        onOpenSettings={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Indexed Cat')).toBeInTheDocument();
    });

    // Clicking active Newest button reverses sort to asc
    await userEvent.click(screen.getByRole('button', { name: /Newest/i }));
    await waitFor(() => {
      expect(mockListCommunityPacks).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'newest', order: 'asc' }),
        0,
        20,
        undefined,
      );
    });

    // Clicking Most Downloads switches to downloads desc, then second click flips to asc
    await userEvent.click(screen.getByRole('button', { name: /Most Downloads/i }));
    await waitFor(() => {
      expect(mockListCommunityPacks).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: 'downloads', order: 'desc' }),
        0,
        20,
        undefined,
      );
    });

    await userEvent.click(screen.getByRole('button', { name: /Preview/i }));
    expect(audioUrls).toEqual(['/api/voicepacks/indexed_pack_1/preview?action=Normal&index=0']);

    vi.unstubAllGlobals();
  });

  it('Shell displays running-game warning banner with Recheck and statusNotice banner', async () => {
    const onRecheck = vi.fn();
    const onClearNotice = vi.fn();

    render(
      <Shell
        activePanel="packs"
        onNavigate={() => {}}
        patchDirty={false}
        gameRunning={true}
        onRecheckGame={onRecheck}
        statusNotice="Vanilla voices restored."
        onClearStatusNotice={onClearNotice}
        error={null}
        onClearError={() => {}}
      >
        <div>Body</div>
      </Shell>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/Mewgenics is currently running/i);
    await userEvent.click(screen.getByRole('button', { name: 'Recheck' }));
    expect(onRecheck).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('status')).toHaveTextContent('Vanilla voices restored.');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onClearNotice).toHaveBeenCalledTimes(1);
  });

  it('VoiceRegistrationPanel and SettingsPanel wire Restore Vanilla Voices and respect gameRunning', async () => {
    const onRestoreReg = vi.fn();
    const { rerender } = render(
      <VoiceRegistrationPanel
        packs={[]}
        mutedBasePacks={[]}
        modRoot="C:\\mods"
        patchDirty={true}
        gameRunning={false}
        onRegenerate={() => {}}
        onRestoreVanilla={onRestoreReg}
        onSetFrequency={() => {}}
      />,
    );

    const restoreBtn = screen.getByRole('button', { name: 'Restore Vanilla Voices' });
    expect(restoreBtn).toBeEnabled();
    await userEvent.click(restoreBtn);
    expect(onRestoreReg).toHaveBeenCalledTimes(1);

    rerender(
      <VoiceRegistrationPanel
        packs={[]}
        mutedBasePacks={[]}
        modRoot="C:\\mods"
        patchDirty={true}
        gameRunning={true}
        onRegenerate={() => {}}
        onRestoreVanilla={onRestoreReg}
        onSetFrequency={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Restore Vanilla Voices' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Regenerate Voice Patch' })).toBeDisabled();

    const onRestoreSettings = vi.fn();
    render(
      <SettingsPanel
        modRoot="C:\\mods"
        autoSync={false}
        gameRunning={false}
        onSetModRoot={() => {}}
        onSetAutoSync={() => {}}
        onRestoreVanilla={onRestoreSettings}
        onScan={() => {}}
      />,
    );
    const settingsRestoreButtons = screen.getAllByRole('button', {
      name: 'Restore Vanilla Voices',
    });
    await userEvent.click(settingsRestoreButtons[settingsRestoreButtons.length - 1]);
    expect(onRestoreSettings).toHaveBeenCalledTimes(1);
  });

  it('InstalledPacksPanel renders Pack Doctor warnings and wires Check Audio, and SettingsPanel toggles Chat Emote Manifest', async () => {
    const onDiagnose = vi.fn();
    const warnedPack: InstalledVoicePack = {
      id: 'ext_loud_cat',
      name: 'External Loud Cat',
      folderName: 'ext_loud_cat',
      gonFileName: 'ext_loud_cat.gon',
      author: 'Community',
      gender: 'male',
      description: '',
      isEnabled: true,
      frequency: 1,
      isBasePack: false,
      installedAt: '',
      packDoctorWarnings: ['Peak clipping detected in 2 clips (max peak 0.0 dBFS).'],
    };

    render(
      <InstalledPacksPanel
        packs={[warnedPack]}
        modRoot="C:\\mods"
        onToggle={() => {}}
        onSetFrequency={() => {}}
        onImport={() => {}}
        onUninstall={() => {}}
        onDiagnosePack={onDiagnose}
        onScan={() => {}}
        patchDirty={false}
      />,
    );

    expect(screen.getByText('Pack Doctor Audio Check')).toBeInTheDocument();
    expect(screen.getByText(/Peak clipping detected in 2 clips/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check Audio' }));
    expect(onDiagnose).toHaveBeenCalledWith('ext_loud_cat');

    const onToggleEmotes = vi.fn();
    render(
      <SettingsPanel
        modRoot="C:\\mods"
        autoSync={false}
        emoteManifestEnabled={true}
        onSetModRoot={() => {}}
        onSetAutoSync={() => {}}
        onSetEmoteManifestEnabled={onToggleEmotes}
        onScan={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Toggle Chat Emote Manifest' }));
    expect(onToggleEmotes).toHaveBeenCalledWith(false);
  });
});
