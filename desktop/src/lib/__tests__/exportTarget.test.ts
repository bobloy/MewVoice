import { describe, it, expect } from 'vitest';
import { mewtatorExportTarget, workshopExportTarget } from '@/lib/exportTarget';
import type { InstalledVoicePack } from '@/types/manager';

const samplePack: InstalledVoicePack = {
  id: 'cat1',
  name: 'Cat 1',
  folderName: 'cat1',
  gonFileName: 'cat1.gon',
  author: '',
  gender: 'male',
  description: '',
  isEnabled: true,
  frequency: 2,
  isBasePack: false,
  installedAt: '',
};

describe('exportTarget', () => {
  it('mewtatorExportTarget builds catgen patch, modinfo.gon, and description.json', () => {
    const artifacts = mewtatorExportTarget.buildArtifacts([samplePack], ['male1']);
    const paths = artifacts.map((a) => a.relativePath);
    expect(paths).toEqual([
      'MewVoice/data/catgen.gon.patch',
      'MewVoice/modinfo.gon',
      'MewVoice/description.json',
    ]);
    expect(artifacts[0].content).toContain('cat1 2');
    expect(artifacts[1].content).toBe('requires_version [1.0 1.1 1.2]\n');
  });

  it('workshopExportTarget is marked unsupported placeholder', () => {
    expect(workshopExportTarget.supported).toBe(false);
    expect(workshopExportTarget.buildArtifacts([samplePack], [])).toEqual([]);
  });
});
