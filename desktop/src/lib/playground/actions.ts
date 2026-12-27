export const VOICE_ACTIONS = [
  'Normal',
  'Hit',
  'Angry',
  'Happy',
  'Death',
  'Sad',
  'Hiss',
  'Purr',
  'Sing',
] as const;

export type VoiceAction = (typeof VOICE_ACTIONS)[number];

export const MAX_DECODE_BYTES = 10 * 1024 * 1024;
