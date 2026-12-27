import { useState, useEffect, useCallback, useRef } from 'react';
import type { AppState, InstalledVoicePack } from '@/types/manager';
import { createDefaultState, migrateAppState, sanitizeFrequency } from '@/types/manager';
import type { VoiceProfile } from '@/types/manager';
import { buildVoicePatch, mergeVoicePatch, hashPatchContent } from '@/lib/patchBuilder';
import * as cmd from '@/lib/commands';

export function useAppState() {
  const [state, setState] = useState<AppState>(createDefaultState());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [patchDirty, setPatchDirty] = useState(false);
  const saveTimeout = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Load state on mount
  useEffect(() => {
    cmd
      .loadState()
      .then((s) => {
        setState(migrateAppState(s));
        setLoading(false);
      })
      .catch(() => {
        // First run — no saved state yet
        setLoading(false);
      });
  }, []);

  // Auto-save state on changes (debounced 500ms)
  useEffect(() => {
    if (loading) return;
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    saveTimeout.current = setTimeout(() => {
      cmd.saveState(state).catch((e) => setError(String(e)));
    }, 500);
    return () => {
      if (saveTimeout.current) clearTimeout(saveTimeout.current);
    };
  }, [state, loading]);

  // Recompute dirty state when packs or muted base packs change
  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => buildVoicePatch(state.packs, state.mutedBasePacks))
      .then((patch) => hashPatchContent(patch))
      .then((hash) => {
        if (!cancelled) {
          setPatchDirty(hash !== state.lastPatchHash);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [state.packs, state.mutedBasePacks, state.lastPatchHash, loading]);

  const setModRoot = useCallback((path: string | null) => {
    setState((s) => ({ ...s, mewtatorModRoot: path }));
  }, []);

  const setAutoSync = useCallback((enabled: boolean) => {
    setState((s) => ({ ...s, autoSync: enabled }));
  }, []);

  const addPack = useCallback((pack: InstalledVoicePack) => {
    setState((s) => ({
      ...s,
      packs: [...s.packs.filter((p) => p.id !== pack.id), pack],
    }));
  }, []);

  const removePack = useCallback((packId: string) => {
    setState((s) => ({
      ...s,
      packs: s.packs.filter((p) => p.id !== packId),
    }));
  }, []);

  const togglePack = useCallback((packId: string) => {
    setState((s) => ({
      ...s,
      packs: s.packs.map((p) =>
        p.id === packId ? { ...p, isEnabled: !p.isEnabled } : p,
      ),
    }));
  }, []);

  const setFrequency = useCallback((packId: string, frequency: number) => {
    const cleanFreq = sanitizeFrequency(frequency, 0);
    setState((s) => ({
      ...s,
      packs: s.packs.map((p) =>
        p.id === packId ? { ...p, frequency: cleanFreq } : p,
      ),
    }));
  }, []);

  const toggleMuteBasePack = useCallback((packId: string) => {
    setState((s) => {
      const muted = s.mutedBasePacks.includes(packId)
        ? s.mutedBasePacks.filter((id) => id !== packId)
        : [...s.mutedBasePacks, packId];
      return { ...s, mutedBasePacks: muted, activeProfileId: null };
    });
  }, []);

  const saveProfile = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setState((s) => {
      const id = `profile_${Date.now()}`;
      const profile: VoiceProfile = {
        id,
        name: trimmed,
        enabledPackIds: s.packs.filter((p) => p.isEnabled && !p.isBasePack).map((p) => p.id),
        frequencies: Object.fromEntries(s.packs.map((p) => [p.id, p.frequency])),
        mutedBasePacks: [...s.mutedBasePacks],
        updatedAt: new Date().toISOString(),
      };
      return {
        ...s,
        profiles: [...s.profiles.filter((p) => p.name.toLowerCase() !== trimmed.toLowerCase()), profile],
        activeProfileId: id,
      };
    });
  }, []);

  const applyProfile = useCallback((profileId: string) => {
    setState((s) => {
      const profile = s.profiles.find((p) => p.id === profileId);
      if (!profile) return s;
      const enabledSet = new Set(profile.enabledPackIds);
      return {
        ...s,
        packs: s.packs.map((p) => {
          if (p.isBasePack) return p;
          const nextFrequency = Object.hasOwn(profile.frequencies, p.id)
            ? sanitizeFrequency(profile.frequencies[p.id], p.frequency)
            : p.frequency;
          return {
            ...p,
            isEnabled: enabledSet.has(p.id),
            frequency: nextFrequency,
          };
        }),
        mutedBasePacks: [...profile.mutedBasePacks],
        activeProfileId: profile.id,
      };
    });
  }, []);

  const deleteProfile = useCallback((profileId: string) => {
    setState((s) => ({
      ...s,
      profiles: s.profiles.filter((p) => p.id !== profileId),
      activeProfileId: s.activeProfileId === profileId ? null : s.activeProfileId,
    }));
  }, []);

  const regeneratePatch = useCallback(async () => {
    if (!state.mewtatorModRoot) {
      setError('Mewtator mod root not configured');
      return;
    }
    try {
      const managedContent = buildVoicePatch(state.packs, state.mutedBasePacks);
      const existing = await cmd.readVoicePatch(state.mewtatorModRoot).catch(() => null);
      const merged = mergeVoicePatch(existing, managedContent);
      await cmd.writeVoicePatch(state.mewtatorModRoot, merged);
      const hash = await hashPatchContent(managedContent);
      setState((s) => ({ ...s, lastPatchHash: hash }));
      setPatchDirty(false);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [state.mewtatorModRoot, state.packs, state.mutedBasePacks]);

  const importZip = useCallback(
    async (zipPath: string) => {
      if (!state.mewtatorModRoot) {
        setError('Mewtator mod root not configured');
        return;
      }
      try {
        const pack = await cmd.installPack(zipPath, state.mewtatorModRoot);
        addPack(pack);
        setError(null);
      } catch (e) {
        setError(String(e));
      }
    },
    [state.mewtatorModRoot, addPack],
  );

  const installPublishedPack = useCallback(
    async (packId: string) => {
      if (!state.mewtatorModRoot) {
        setError('Mewtator mod root not configured');
        return;
      }
      try {
        const pack = await cmd.installPublishedPack(packId, state.mewtatorModRoot);
        addPack(pack);
        setError(null);
      } catch (e) {
        setError(String(e));
      }
    },
    [state.mewtatorModRoot, addPack],
  );

  const uninstallPack = useCallback(
    async (packId: string) => {
      if (!state.mewtatorModRoot) return;
      const pack = state.packs.find((p) => p.id === packId);
      if (!pack) return;
      try {
        await cmd.uninstallPack(state.mewtatorModRoot, pack.folderName);
        removePack(packId);
        setError(null);
      } catch (e) {
        setError(String(e));
      }
    },
    [state.mewtatorModRoot, state.packs, removePack],
  );

  const scanPacks = useCallback(async () => {
    if (!state.mewtatorModRoot) return;
    try {
      const packs = await cmd.scanInstalledPacks(state.mewtatorModRoot);
      setState((s) => {
        const existing = new Map(s.packs.map((p) => [p.id, p]));
        // Update/add custom packs found on disk, preserving user settings for known packs.
        // Custom packs absent from scan results were deleted from disk and are dropped.
        // Base packs are not managed by MewVoice and are always preserved.
        const merged = packs.map((scanned) => {
          const prev = existing.get(scanned.id);
          if (prev) {
            // Keep user's enabled/frequency settings, update metadata
            return { ...scanned, isEnabled: prev.isEnabled, frequency: prev.frequency };
          }
          return scanned;
        });
        const basePacks = s.packs.filter((p) => p.isBasePack);
        return { ...s, packs: [...basePacks, ...merged] };
      });
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [state.mewtatorModRoot]);

  return {
    state,
    loading,
    error,
    patchDirty,
    setModRoot,
    setAutoSync,
    addPack,
    removePack,
    togglePack,
    setFrequency,
    toggleMuteBasePack,
    saveProfile,
    applyProfile,
    deleteProfile,
    regeneratePatch,
    importZip,
    installPublishedPack,
    uninstallPack,
    scanPacks,
    clearError: () => setError(null),
  };
}
