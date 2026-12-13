import type { HitEvent, SessionConfig } from './engine';
import { INPUT_KINDS, type InputKind } from './input';
import { readKey, writeKey } from './storage';

/** Calibration run: 90 BPM quarter notes in 4/4, one measure of count-in, four played. */
export const CALIBRATION_CONFIG: SessionConfig = {
  bpm: 90,
  beatsPerMeasure: 4,
  subdivision: 1,
  steps: [true, true, true, true],
  toleranceMs: 30,
  silenceMeasures: 1,
};
export const CALIBRATION_COUNT_IN_MEASURES = 1;
export const CALIBRATION_MEASURES = 4;
/** Hits further than this from their note are ignored as noise. */
export const CALIBRATION_WINDOW_MS = 150;
export const MIN_CALIBRATION_HITS = 8;

/**
 * Per input kind: ms subtracted from raw hit times, within ±CALIBRATION_WINDOW_MS. Positive
 * when hits register late (input lag), negative when they land early (anticipation, or
 * lining up with a delayed drum sound): sessions are then scored relative to that habit.
 */
export type InputOffsets = Record<InputKind, number>;

/** The offset a session subtracted from its hits, for the input kind it was played with. */
export interface AppliedOffset {
  kind: InputKind;
  offsetMs: number;
}

export const INPUT_KIND_LABEL: Record<InputKind, string> = { keyboard: 'Keyboard / TAP', midi: 'MIDI' };

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export type CalibrationResult =
  /** offsetMs: median deviation, rounded (negative = early). */
  | { ok: true; offsetMs: number; used: number }
  | { ok: false; used: number };

/** Median deviation of scored (non-extra) hits within ±CALIBRATION_WINDOW_MS. */
export function computeOffset(hits: readonly Pick<HitEvent, 'result' | 'deviationMs'>[]): CalibrationResult {
  const devs = hits
    .filter((h) => h.result !== 'extra' && Math.abs(h.deviationMs) <= CALIBRATION_WINDOW_MS)
    .map((h) => h.deviationMs);
  if (devs.length < MIN_CALIBRATION_HITS) return { ok: false, used: devs.length };
  return { ok: true, offsetMs: Math.round(median(devs)) || 0, used: devs.length };
}

/** The kind that produced most hits (ties favour the first listed kind); null if none. */
export function dominantKind(kinds: readonly InputKind[]): InputKind | null {
  let best: InputKind | null = null;
  let bestCount = 0;
  for (const kind of INPUT_KINDS) {
    const count = kinds.filter((k) => k === kind).length;
    if (count > bestCount) {
      best = kind;
      bestCount = count;
    }
  }
  return best;
}

export function describeOffset(offsetMs: number): string {
  if (offsetMs === 0) return 'right on the beat';
  return `${Math.abs(offsetMs)} ms ${offsetMs < 0 ? 'early' : 'late'}`;
}

/**
 * Parses stored offsets; anything missing, malformed or beyond ±CALIBRATION_WINDOW_MS is 0.
 * `legacy`: the v1 store, where a negative value was an old anticipation offset and is dropped.
 */
export function parseOffsets(raw: string | null, legacy = false): InputOffsets {
  const out: InputOffsets = { keyboard: 0, midi: 0 };
  if (!raw) return out;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof data !== 'object' || data === null) return out;
  for (const kind of INPUT_KINDS) {
    const v = (data as Record<string, unknown>)[kind];
    const min = legacy ? 0 : -CALIBRATION_WINDOW_MS;
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= CALIBRATION_WINDOW_MS) out[kind] = v;
  }
  return out;
}

const OFFSETS_KEY = 'metro-practice.input-offsets.v2';
const LEGACY_OFFSETS_KEY = 'metro-practice.input-offsets.v1';

export function loadOffsets(): InputOffsets {
  const raw = readKey(OFFSETS_KEY);
  return raw === null ? parseOffsets(readKey(LEGACY_OFFSETS_KEY), true) : parseOffsets(raw);
}
export const saveOffsets = (o: InputOffsets): void => writeKey(OFFSETS_KEY, JSON.stringify(o));
