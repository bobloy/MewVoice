const ALLOWED_STEAM_AVATAR_HOSTS = new Set([
  'avatars.steamstatic.com',
  'avatars.akamai.steamstatic.com',
  'avatars.cloudflare.steamstatic.com',
]);

/**
 * Validate and normalize a Steam avatar URL.
 * Only allows HTTPS URLs on trusted Steam avatar CDN hostnames.
 */
export function sanitizeSteamAvatarUrl(url: string | undefined | null): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_STEAM_AVATAR_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (parsed.username || parsed.password || parsed.port) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
