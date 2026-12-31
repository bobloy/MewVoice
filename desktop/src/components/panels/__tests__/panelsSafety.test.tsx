/// <reference types="vitest/globals" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
});
