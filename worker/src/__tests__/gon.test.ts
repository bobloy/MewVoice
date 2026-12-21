import { describe, it, expect } from 'vitest';
import { generateVoiceGon } from '../lib/gon';

describe('generateVoiceGon', () => {
  it('omits distinctly_female for male voices and falls back to Normal[0]', () => {
    const gon = generateVoiceGon(
      'custom_cat_1234',
      'voices/custom_cat_1234',
      { Normal: ['normal1.wav', 'normal2.wav'], Hit: ['hit1.wav'] },
      false,
    );
    expect(gon).toContain('#include voice_template.gon');
    expect(gon).toContain('SetName custom_cat_1234');
    expect(gon).toContain('Folder "voices/custom_cat_1234"');
    expect(gon).not.toContain('distinctly_female');
    expect(gon).toContain('files [hit1.wav]');
    // Missing action falls back to Normal[0]
    expect(gon).toContain('Sing {\n        files [normal1.wav]\n        #SING_PARAMS\n    }');
  });

  it('includes distinctly_female true for female voices', () => {
    const gon = generateVoiceGon('pack_f', 'voices/pack_f', { Normal: ['normal1.wav'] }, true);
    expect(gon).toContain('distinctly_female true');
  });

  it('emits empty SoundEffectGroups when no actions have files', () => {
    const gon = generateVoiceGon('empty', 'voices/empty', {}, false);
    expect(gon).toContain('SoundEffectGroups {\n}');
  });
});
