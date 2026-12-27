/**
 * Playable singing melodies and 1-octave keyboard mapping for the Cat Playground.
 * Semitone offsets are relative to the cat's base pitch (0 = natural clip pitch).
 */

export interface MelodyNote {
  /** Semitone offset relative to base pitch, or null for a rest. */
  semitone: number | null;
  /** Duration in beats. */
  beats: number;
}

export interface PlaygroundMelody {
  id: string;
  name: string;
  bpm: number;
  description: string;
  notes: readonly MelodyNote[];
}

export interface PianoKey {
  label: string;
  shortcut: string;
  semitone: number;
}

export const PIANO_KEYS: readonly PianoKey[] = [
  { label: 'C', shortcut: 'A', semitone: 0 },
  { label: 'D', shortcut: 'S', semitone: 2 },
  { label: 'E', shortcut: 'D', semitone: 4 },
  { label: 'F', shortcut: 'F', semitone: 5 },
  { label: 'G', shortcut: 'G', semitone: 7 },
  { label: 'A', shortcut: 'H', semitone: 9 },
  { label: 'B', shortcut: 'J', semitone: 11 },
  { label: 'C+', shortcut: 'K', semitone: 12 },
] as const;

export const PLAYGROUND_MELODIES: readonly PlaygroundMelody[] = [
  {
    id: 'cat-waltz',
    name: 'Cat Waltz',
    bpm: 138,
    description: 'Bouncy 3/4 house melody',
    notes: [
      { semitone: 0, beats: 1 },
      { semitone: 4, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 9, beats: 1.5 },
      { semitone: 7, beats: 0.5 },
      { semitone: 4, beats: 1 },
      { semitone: 5, beats: 1 },
      { semitone: 4, beats: 1 },
      { semitone: 2, beats: 1 },
      { semitone: 4, beats: 2 },
      { semitone: null, beats: 1 },
      { semitone: 0, beats: 1 },
      { semitone: 4, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 12, beats: 1.5 },
      { semitone: 11, beats: 0.5 },
      { semitone: 9, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 5, beats: 1 },
      { semitone: 2, beats: 1 },
      { semitone: 0, beats: 2 },
    ],
  },
  {
    id: 'alley-strut',
    name: 'Alley Strut',
    bpm: 124,
    description: 'Swinging minor groove',
    notes: [
      { semitone: 0, beats: 0.75 },
      { semitone: 3, beats: 0.75 },
      { semitone: 5, beats: 0.5 },
      { semitone: 7, beats: 1 },
      { semitone: 6, beats: 0.5 },
      { semitone: 5, beats: 0.5 },
      { semitone: 3, beats: 1 },
      { semitone: 0, beats: 0.5 },
      { semitone: null, beats: 0.5 },
      { semitone: 3, beats: 0.75 },
      { semitone: 5, beats: 0.75 },
      { semitone: 7, beats: 0.5 },
      { semitone: 10, beats: 1 },
      { semitone: 7, beats: 0.5 },
      { semitone: 5, beats: 0.5 },
      { semitone: 3, beats: 1 },
      { semitone: 0, beats: 1.5 },
    ],
  },
  {
    id: 'lullaby-purr',
    name: 'Lullaby Purr',
    bpm: 96,
    description: 'Slow cozy ballad',
    notes: [
      { semitone: 4, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 9, beats: 2 },
      { semitone: 7, beats: 1 },
      { semitone: 4, beats: 1 },
      { semitone: 2, beats: 2 },
      { semitone: 0, beats: 1 },
      { semitone: 2, beats: 1 },
      { semitone: 4, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 5, beats: 1.5 },
      { semitone: 4, beats: 0.5 },
      { semitone: 2, beats: 1 },
      { semitone: 0, beats: 2 },
    ],
  },
  {
    id: 'boss-aria',
    name: 'Boss Battle Aria',
    bpm: 148,
    description: 'Dramatic operatic solo',
    notes: [
      { semitone: 0, beats: 1 },
      { semitone: 0, beats: 0.5 },
      { semitone: 3, beats: 0.5 },
      { semitone: 7, beats: 1.5 },
      { semitone: 6, beats: 0.5 },
      { semitone: 7, beats: 1 },
      { semitone: 8, beats: 1 },
      { semitone: 7, beats: 2 },
      { semitone: 12, beats: 1.5 },
      { semitone: 10, beats: 0.5 },
      { semitone: 8, beats: 1 },
      { semitone: 7, beats: 1 },
      { semitone: 3, beats: 1 },
      { semitone: 2, beats: 1 },
      { semitone: 0, beats: 2 },
    ],
  },
  {
    id: 'chaos-scale',
    name: 'Octave Warmup',
    bpm: 162,
    description: 'Full-octave vocal arpeggio test',
    notes: [
      { semitone: 0, beats: 0.5 },
      { semitone: 2, beats: 0.5 },
      { semitone: 4, beats: 0.5 },
      { semitone: 5, beats: 0.5 },
      { semitone: 7, beats: 0.5 },
      { semitone: 9, beats: 0.5 },
      { semitone: 11, beats: 0.5 },
      { semitone: 12, beats: 1 },
      { semitone: 11, beats: 0.5 },
      { semitone: 9, beats: 0.5 },
      { semitone: 7, beats: 0.5 },
      { semitone: 5, beats: 0.5 },
      { semitone: 4, beats: 0.5 },
      { semitone: 2, beats: 0.5 },
      { semitone: 0, beats: 1.5 },
    ],
  },
] as const;

export function getMelodyDurationSec(melody: PlaygroundMelody): number {
  const beatSec = 60 / melody.bpm;
  return melody.notes.reduce((sum, note) => sum + note.beats * beatSec, 0);
}
