import { describe, it, expect } from 'vitest';
import { sanitizeSteamAvatarUrl } from '@/lib/url';

describe('sanitizeSteamAvatarUrl', () => {
  it('allows trusted HTTPS Steam avatar CDN hostnames', () => {
    expect(
      sanitizeSteamAvatarUrl('https://avatars.steamstatic.com/abc123_full.jpg'),
    ).toBe('https://avatars.steamstatic.com/abc123_full.jpg');
    expect(
      sanitizeSteamAvatarUrl('https://avatars.akamai.steamstatic.com/abc123.jpg'),
    ).toBe('https://avatars.akamai.steamstatic.com/abc123.jpg');
    expect(
      sanitizeSteamAvatarUrl('https://avatars.cloudflare.steamstatic.com/abc123.jpg'),
    ).toBe('https://avatars.cloudflare.steamstatic.com/abc123.jpg');
    expect(
      sanitizeSteamAvatarUrl('  HTTPS://AVATARS.STEAMSTATIC.COM/abc.jpg  '),
    ).toBe('https://avatars.steamstatic.com/abc.jpg');
  });

  it('rejects non-HTTPS schemes, untrusted hosts, userinfo, ports, and empty values', () => {
    const rejected = [
      null,
      undefined,
      '',
      'not-a-url',
      '/local/avatar.png',
      'http://avatars.steamstatic.com/abc.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'https://evil.example/avatar.jpg',
      'https://evil.avatars.steamstatic.com/avatar.jpg',
      'https://avatars.steamstatic.com.evil.example/avatar.jpg',
      'https://community.fastly.steamstatic.com/public/images/signinthroughsteam/sits_01.png',
      'https://user:pass@avatars.steamstatic.com/abc.jpg',
      'https://avatars.steamstatic.com:8443/abc.jpg',
    ];

    for (const candidate of rejected) {
      expect(sanitizeSteamAvatarUrl(candidate)).toBeNull();
    }
  });
});
