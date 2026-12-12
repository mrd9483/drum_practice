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
 * Per input kind: input lag (ms) to subtract from raw hit times; never negative. Lag can
 * only make hits register late; playing early is anticipation, which is not corrected.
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
  /** measuredMs: median deviation (negative = early); offsetMs: the lag to correct, max(0, measured). */
  | { ok: true; measuredMs: number; offsetMs: number; used: number }
  | { ok: false; used: number };

/**
 * Median deviation of scored (non-extra) hits within ±CALIBRATION_WINDOW_MS. Only a late
 * median becomes an offset: early hits are anticipation, not lag.
 */
export function computeOffset(hits: readonly Pick<HitEvent, 'result' | 'deviationMs'>[]): CalibrationResult {
  const devs = hits
    .filter((h) => h.result !== 'extra' && Math.abs(h.deviationMs) <= CALIBRATION_WINDOW_MS)
    .map((h) => h.deviationMs);
  if (devs.length < MIN_CALIBRATION_HITS) return { ok: false, used: devs.length };
  const measuredMs = Math.round(median(devs));
  return { ok: true, measuredMs, offsetMs: Math.max(0, measuredMs), used: devs.length };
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

/** Parses stored offsets; anything missing, malformed or negative (an old anticipation offset) is 0. */
export function parseOffsets(raw: string | null): InputOffsets {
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
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= CALIBRATION_WINDOW_MS) out[kind] = v;
  }
  return out;
}

const OFFSETS_KEY = 'metro-practice.input-offsets.v1';

export const loadOffsets = (): InputOffsets => parseOffsets(readKey(OFFSETS_KEY));
export const saveOffsets = (o: InputOffsets): void => writeKey(OFFSETS_KEY, JSON.stringify(o));
