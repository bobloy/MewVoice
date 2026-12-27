export const MEWVOICE_URL = 'https://mewvoice.com';
export const MEWTATOR_URL = 'https://www.nexusmods.com/mewgenics/mods/1';

const ALLOWED_EXTERNAL_HOSTS = new Set(['mewvoice.com', 'www.nexusmods.com']);

/**
 * Validate that an external URL uses HTTPS on an explicitly allowlisted host.
 */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.port === '' &&
      ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * Open an external URL using Tauri's opener plugin in desktop builds, or
 * window.open in plain browser mode. Returns false if blocked or opening fails.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isAllowedExternalUrl(url)) {
    console.error(`Blocked untrusted external URL: ${url}`);
    return false;
  }

  try {
    if ('__TAURI_INTERNALS__' in window) {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
    return true;
  } catch (e) {
    console.error(`Failed to open ${url}:`, e);
    return false;
  }
}
