export const MEWVOICE_URL = 'https://mewvoice.com';
export const MEWTATOR_URL = 'https://www.nexusmods.com/mewgenics/mods/1';

/**
 * Open an external URL using Tauri's opener plugin in desktop builds, or
 * window.open in plain browser mode. Returns false if opening fails.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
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
