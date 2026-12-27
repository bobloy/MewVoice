/// <reference types="vitest/globals" />
/// <reference types="@testing-library/jest-dom" />

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InstalledPacksPanel from '../InstalledPacksPanel';
import SettingsPanel from '../SettingsPanel';
import { isAllowedExternalUrl, openExternalUrl } from '@/lib/externalLinks';

const mockOpenUrl = vi.fn();
const mockDetectModPaths = vi.fn();

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: mockOpenUrl,
}));

vi.mock('@/lib/commands', async () => {
  const actual = await vi.importActual<typeof import('@/lib/commands')>('@/lib/commands');
  return {
    ...actual,
    detectModPaths: (...args: unknown[]) => mockDetectModPaths(...args),
  };
});

function renderPanel() {
  render(
    <InstalledPacksPanel
      packs={[]}
      modRoot="/"
      onToggle={() => {}}
      onSetFrequency={() => {}}
      onImport={() => {}}
      onUninstall={() => {}}
      onScan={() => {}}
      patchDirty={false}
    />,
  );
}

function getPrimaryDownloadButton() {
  return screen.getAllByRole('button', { name: 'Download More Voices' })[0];
}

describe('InstalledPacksPanel opener behavior', () => {
  beforeEach(() => {
    mockOpenUrl.mockReset();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('opens mewvoice with opener plugin in Tauri runtime', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockOpenUrl.mockResolvedValueOnce(undefined);

    renderPanel();
    await userEvent.click(getPrimaryDownloadButton());

    expect(mockOpenUrl).toHaveBeenCalledWith('https://mewvoice.com');
  });

  it('uses window.open when not running in Tauri runtime', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValueOnce(null);

    renderPanel();
    await userEvent.click(getPrimaryDownloadButton());

    expect(mockOpenUrl).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith('https://mewvoice.com', '_blank', 'noopener,noreferrer');
  });

  it('shows manual fallback and copies link when opener fails in Tauri runtime', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockOpenUrl.mockRejectedValueOnce(new Error('blocked'));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderPanel();
    await userEvent.click(getPrimaryDownloadButton());

    await waitFor(() => {
      expect(screen.getByText('Open MewVoice manually')).toBeInTheDocument();
    });
    expect(writeText).toHaveBeenCalledWith('https://mewvoice.com');
    expect(screen.getByText('Link copied to clipboard.')).toBeInTheDocument();
  });
});

describe('SettingsPanel Mewtator download link', () => {
  beforeEach(() => {
    mockOpenUrl.mockReset();
    mockDetectModPaths.mockReset();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('opens Mewtator on NexusMods with opener plugin in Tauri when auto-detect finds nothing', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockDetectModPaths.mockResolvedValueOnce([]);
    mockOpenUrl.mockResolvedValueOnce(undefined);

    render(
      <SettingsPanel
        modRoot={null}
        autoSync={false}
        onSetModRoot={() => {}}
        onSetAutoSync={() => {}}
        onScan={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Auto-Detect' }));
    await waitFor(() => {
      expect(screen.getByText(/No Mewtator or Mewgenics mods folder found/i)).toBeInTheDocument();
    });

    const buttons = screen.getAllByRole('button', { name: 'Download Mewtator' });
    await userEvent.click(buttons[buttons.length - 1]);

    expect(mockOpenUrl).toHaveBeenCalledWith('https://www.nexusmods.com/mewgenics/mods/1');
  });

  it('opens Mewtator with window.open outside Tauri runtime', async () => {
    mockDetectModPaths.mockResolvedValueOnce([]);
    const openSpy = vi.spyOn(window, 'open').mockReturnValueOnce(null);

    render(
      <SettingsPanel
        modRoot={null}
        autoSync={false}
        onSetModRoot={() => {}}
        onSetAutoSync={() => {}}
        onScan={() => {}}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Auto-Detect' }));
    await waitFor(() => {
      expect(screen.getByText(/No Mewtator or Mewgenics mods folder found/i)).toBeInTheDocument();
    });

    const buttons = screen.getAllByRole('button', { name: 'Download Mewtator' });
    await userEvent.click(buttons[buttons.length - 1]);

    expect(mockOpenUrl).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith(
      'https://www.nexusmods.com/mewgenics/mods/1',
      '_blank',
      'noopener,noreferrer',
    );
  });
});

describe('openExternalUrl allowlist', () => {
  beforeEach(() => {
    mockOpenUrl.mockReset();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('allows only HTTPS URLs on mewvoice.com and www.nexusmods.com', () => {
    expect(isAllowedExternalUrl('https://mewvoice.com')).toBe(true);
    expect(isAllowedExternalUrl('https://mewvoice.com/packs')).toBe(true);
    expect(isAllowedExternalUrl('https://www.nexusmods.com/mewgenics/mods/1')).toBe(true);

    for (const badUrl of [
      'http://mewvoice.com',
      'https://mewvoice.com.evil.com',
      'https://evil.example',
      'javascript:alert(1)',
      'file:///C:/Windows/calc.exe',
      'https://user@mewvoice.com',
      'https://mewvoice.com:8443',
      'not a url',
    ]) {
      expect(isAllowedExternalUrl(badUrl)).toBe(false);
    }
  });

  it('blocks untrusted URLs without calling opener or window.open', async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);

    expect(await openExternalUrl('http://mewvoice.com')).toBe(false);
    expect(await openExternalUrl('https://evil.example/phish')).toBe(false);
    expect(await openExternalUrl('javascript:alert(1)')).toBe(false);

    expect(mockOpenUrl).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});
