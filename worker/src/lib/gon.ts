/**
 * GON Voice File Generator for Mewgenics.
 */

const GON_ACTIONS = ['Angry', 'Death', 'Happy', 'Hiss', 'Hit', 'Normal', 'Purr', 'Sad', 'Sing'];
const SAFE_SET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_FOLDER_RE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const SAFE_AUDIO_FILENAME_RE = /^[A-Za-z0-9_-]{1,64}\.(?:wav|ogg|mp3)$/i;

/**
 * Generate a .gon voice definition file matching the Mewgenics game format.
 */
export function generateVoiceGon(
  setName: string,
  folder: string,
  actionFiles: Record<string, string[]>,
  isFemale: boolean = false,
): string {
  if (!SAFE_SET_NAME_RE.test(setName)) {
    throw new Error('Invalid GON setName');
  }
  if (!folder || folder.length > 128 || !SAFE_FOLDER_RE.test(folder)) {
    throw new Error('Invalid GON folder');
  }

  for (const action of GON_ACTIONS) {
    const flist = actionFiles[action];
    if (flist === undefined) continue;
    if (!Array.isArray(flist)) {
      throw new Error(`Invalid file list for action ${action}`);
    }
    for (const fileName of flist) {
      if (typeof fileName !== 'string' || !SAFE_AUDIO_FILENAME_RE.test(fileName)) {
        throw new Error(`Invalid audio filename in GON: ${String(fileName)}`);
      }
    }
  }

  const lines: string[] = [];
  lines.push('#include voice_template.gon');
  lines.push(`SetName ${setName}`);
  lines.push(`Folder "${folder}"`);
  lines.push('');

  if (isFemale) {
    lines.push('Meta {');
    lines.push('    distinctly_female true');
    lines.push('}');
    lines.push('');
  }

  lines.push('SoundEffectGroups {');

  for (const action of GON_ACTIONS) {
    let flist = actionFiles[action] || [];

    // Fallback to Normal if action has no clips
    if (flist.length === 0) {
      const fallback = actionFiles['Normal'] || [];
      flist = fallback.length > 0 ? [fallback[0]] : [];
    }

    if (flist.length === 0) continue;

    const fileList = flist.join(' ');
    lines.push(`    ${action} {`);
    lines.push(`        files [${fileList}]`);
    lines.push(`        #${action.toUpperCase()}_PARAMS`);
    lines.push('    }');
  }

  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

