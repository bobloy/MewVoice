import type { InstalledVoicePack } from '@/types/manager';
import { buildVoicePatch, mergeVoicePatch } from '@/lib/patchBuilder';

export interface ExportArtifact {
  /** Relative path from the mod root directory. */
  relativePath: string;
  content: string;
}

export interface ExportTarget {
  id: string;
  label: string;
  supported: boolean;
  buildArtifacts: (
    packs: InstalledVoicePack[],
    mutedBasePacks: string[],
    existingPatch?: string | null,
  ) => ExportArtifact[];
}

export const mewtatorExportTarget: ExportTarget = {
  id: 'mewtator',
  label: 'Mewtator mod folder',
  supported: true,
  buildArtifacts(packs, mutedBasePacks, existingPatch) {
    const patch = mergeVoicePatch(existingPatch, buildVoicePatch(packs, mutedBasePacks));
    return [
      {
        relativePath: 'MewVoice/data/catgen.gon.patch',
        content: patch,
      },
      {
        relativePath: 'MewVoice/modinfo.gon',
        content: 'requires_version [1.0 1.1 1.2]\n',
      },
      {
        relativePath: 'MewVoice/description.json',
        content: JSON.stringify(
          {
            name: 'MewVoice Master Mod',
            description: 'Merged voice pack registrations from MewVoice Desktop',
            author: 'MewVoice',
            version: '1.0.0',
          },
          null,
          2,
        ),
      },
    ];
  },
};

/** Placeholder for future Steam Workshop export support. */
export const workshopExportTarget: ExportTarget = {
  id: 'workshop',
  label: 'Steam Workshop (coming soon)',
  supported: false,
  buildArtifacts() {
    return [];
  },
};
