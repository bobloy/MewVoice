import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  logout,
  uploadVoicePack,
  publishVoicePack,
  listVoicePacks,
  voteVoicePack,
  deleteVoicePack,
  getDownloadUrl,
  getPublishedDownloadUrl,
  getPreviewUrl,
} from '@/lib/api';
import { VOICE_ACTIONS, VoiceAction, VoicePack, AudioClip } from '@/types/voicepack';

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeMinimalPack(): VoicePack {
  const clips = Object.fromEntries(VOICE_ACTIONS.map((a) => [a, []])) as unknown as Record<
    VoiceAction,
    AudioClip[]
  >;
  clips.Normal = [
    {
      id: 'c1',
      action: 'Normal',
      blob: new Blob([new Uint8Array(16)], { type: 'audio/wav' }),
      url: 'blob:test',
      duration: 0.5,
      fileName: 'normal_1.wav',
      isValid: true,
      validationErrors: [],
      validationWarnings: [],
    },
  ];
  return {
    name: 'Test Cat',
    author: 'Tester',
    gender: 'male',
    description: 'Meow',
    clips,
  };
}

describe('api client security contract', () => {
  it('encodes interpolated IDs and query parameters', () => {
    expect(getDownloadUrl('../evil?x=1')).toBe('/api/voicepacks/..%2Fevil%3Fx%3D1/download');
    expect(getPublishedDownloadUrl('a/b#c')).toBe('/api/voicepacks/a%2Fb%23c/download-published');
    expect(getPreviewUrl('id/1', 'Normal&foo=bar')).toBe(
      '/api/voicepacks/id%2F1/preview?action=Normal%26foo%3Dbar',
    );
    expect(getPreviewUrl('id/1', 'Normal', 2)).toBe(
      '/api/voicepacks/id%2F1/preview?action=Normal&index=2',
    );
    expect(getPreviewUrl('id/1', 'Normal', 0)).toBe(
      '/api/voicepacks/id%2F1/preview?action=Normal&index=0',
    );
    // Invalid or action-less indices are omitted
    expect(getPreviewUrl('id/1', undefined, 2)).toBe('/api/voicepacks/id%2F1/preview');
    expect(getPreviewUrl('id/1', 'Normal', -1)).toBe('/api/voicepacks/id%2F1/preview?action=Normal');
    expect(getPreviewUrl('id/1', 'Normal', 1.5)).toBe('/api/voicepacks/id%2F1/preview?action=Normal');
    expect(getPreviewUrl('id/1')).toBe('/api/voicepacks/id%2F1/preview');
  });

  it('sends X-Requested-With on logout and throws on non-OK response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, status: 500 });
    vi.stubGlobal('fetch', fetchMock);

    await logout();
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'fetch' },
    });

    await expect(logout()).rejects.toThrow('Logout failed');
  });

  it('sends X-Requested-With on uploadVoicePack and returns claimToken', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'pack-1',
        downloadUrl: '/api/voicepacks/pack-1/download',
        claimToken: 'tok-abc',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await uploadVoicePack(makeMinimalPack());
    expect(res.claimToken).toBe('tok-abc');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/voicepacks/build');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'X-Requested-With': 'fetch' });
  });

  it('sends X-Requested-With, JSON body, and optional X-Build-Token on publishVoicePack', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'pack-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await publishVoicePack('pack/1', 'secret-token');
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/voicepacks/pack%2F1/publish', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Build-Token': 'secret-token',
      },
      body: '{}',
    });

    await publishVoicePack('pack-2');
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/voicepacks/pack-2/publish', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: '{}',
    });
  });

  it('sends X-Requested-With and encodes packId on vote and delete', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ score: 1, userVote: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await voteVoicePack('pack/1', 1);
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/voicepacks/pack%2F1/vote', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ vote: 1 }),
    });

    await deleteVoicePack('pack/1');
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/voicepacks/pack%2F1', {
      method: 'DELETE',
      credentials: 'include',
      headers: { 'X-Requested-With': 'fetch' },
    });
  });

  it('passes order=asc only when reversed in listVoicePacks', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ packs: [], total: 0, hasMore: false, nextCursor: null }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await listVoicePacks({ sort: 'downloads', order: 'desc' });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/voicepacks?offset=0&limit=20&sort=downloads');

    await listVoicePacks({ sort: 'downloads', order: 'asc' });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/voicepacks?offset=0&limit=20&sort=downloads&order=asc');
  });
});
