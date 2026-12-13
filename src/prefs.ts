import { DEFAULT_VOICE, isVoiceId, type VoiceId } from './sounds';
import { readKey, writeKey } from './storage';

/** Count-in lengths offered in the Session card; 0 = off (first hit sets the grid). */
export const COUNT_IN_OPTIONS: readonly number[] = [0, 1, 2, 4];
export const DEFAULT_COUNT_IN = 2;

/** Session lengths offered in the Session card, in seconds; 0 = until the player stops (silence). */
export const LENGTH_OPTIONS: readonly { seconds: number; label: string }[] = [
  { seconds: 0, label: 'Until I stop (silence)' },
  { seconds: 30, label: '30 s' },
  { seconds: 60, label: '1 min' },
  { seconds: 120, label: '2 min' },
  { seconds: 180, label: '3 min' },
  { seconds: 300, label: '5 min' },
];

const COUNT_IN_KEY = 'metro-practice.count-in.v1';
const VOICE_KEY = 'metro-practice.voice.v1';
const LENGTH_KEY = 'metro-practice.length.v1';
const DROP_OUT_KEY = 'metro-practice.drop-out.v1';
const METRONOME_KEY = 'metro-practice.metronome.v1';

export function parseCountIn(raw: string | null): number {
  const n = Number(raw);
  return raw !== null && COUNT_IN_OPTIONS.includes(n) ? n : DEFAULT_COUNT_IN;
}

export const parseVoice = (raw: string | null): VoiceId => (isVoiceId(raw) ? raw : DEFAULT_VOICE);

/** Stored length in seconds; unknown values fall back to 0 (until I stop). */
export function parseLength(raw: string | null): number {
  const n = Number(raw);
  return raw !== null && LENGTH_OPTIONS.some((o) => o.seconds === n) ? n : 0;
}

/** Whole measures closest to `seconds`, at least one. */
export const measuresForSeconds = (seconds: number, measureMs: number): number =>
  Math.max(1, Math.round((seconds * 1000) / measureMs));

export const loadCountIn = (): number => parseCountIn(readKey(COUNT_IN_KEY));
export const saveCountIn = (measures: number): void => writeKey(COUNT_IN_KEY, String(measures));
export const loadVoice = (): VoiceId => parseVoice(readKey(VOICE_KEY));
export const saveVoice = (voice: VoiceId): void => writeKey(VOICE_KEY, voice);
export const loadLength = (): number => parseLength(readKey(LENGTH_KEY));
export const saveLength = (seconds: number): void => writeKey(LENGTH_KEY, String(seconds));
export const loadDropOut = (): boolean => readKey(DROP_OUT_KEY) === '1';
export const saveDropOut = (on: boolean): void => writeKey(DROP_OUT_KEY, on ? '1' : '0');
/** On unless the player turned it off. */
export const loadMetronome = (): boolean => readKey(METRONOME_KEY) !== '0';
export const saveMetronome = (on: boolean): void => writeKey(METRONOME_KEY, on ? '1' : '0');
