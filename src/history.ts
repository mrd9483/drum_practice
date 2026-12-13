import type { AppliedOffset } from './calibration';
import type { SessionConfig, Summary } from './engine';
import { INPUT_KINDS, type InputKind } from './input';
import { MAX_VELOCITY, analyzeIntensity, traceFromSummary, type SessionTrace, type TraceResult } from './analysis';
import { entryToken, fromSteps, TICKS_PER_BEAT } from './notation/pattern';

/** One-letter result codes keep stored per-hit data compact. */
const RESULT_CODE = {
  perfect: 'p',
  early: 'e',
  late: 'l',
  extra: 'x',
  anchor: 'a',
} as const satisfies Record<TraceResult, string>;
type ResultCode = (typeof RESULT_CODE)[TraceResult];
const CODE_RESULT = Object.fromEntries(
  Object.entries(RESULT_CODE).map(([result, code]) => [code, result]),
) as Record<ResultCode, TraceResult>;

/** Compact per-hit data: hits are [measure, step, deviation ms (rounded), result code, MIDI velocity (MIDI hits only)]. */
export interface StoredTrace {
  steps: number;
  hits: [number, number, number, ResultCode, number?][];
  missed: [number, number][];
  /** Accented steps of the pattern; absent when it had none. */
  accents?: number[];
}

export interface HistoryEntry {
  /** Unique id (UUID) used to upload the session once; absent on entries saved before cloud sync. */
  id?: string;
  date: string;
  bpm: number;
  beatsPerMeasure: number;
  subdivision: number;
  pattern: string;
  toleranceMs: number;
  endedEarly: boolean;
  totalExpected: number;
  perfect: number;
  early: number;
  late: number;
  missed: number;
  extra: number;
  measuresPlayed: number;
  meanAbsDeviationMs: number;
  percent: { perfect: number; early: number; late: number; missed: number };
  /** Input most hits came from; absent (with offsetMs) on entries saved before it was recorded. */
  inputKind?: InputKind;
  /** Calibrated offset (ms) subtracted from that input's hits. */
  offsetMs?: number;
  /** Fixed session length in measures; absent for sessions that ended on silence (and old entries). */
  lengthMeasures?: number;
  /** The length as chosen, e.g. "2 min". */
  lengthLabel?: string;
  /** Measure (0-based) from which the metronome dropped out; absent when it didn't. */
  dropMeasure?: number;
  /** Measure (0-based) from which the click came back after the drop-out; absent when it didn't. */
  returnMeasure?: number;
  /** Intensity evenness (0–100) of a MIDI session with enough hits; absent otherwise. */
  evennessPct?: number;
  /** Per-hit data; absent on old entries and stripped beyond the newest MAX_TRACED_HISTORY. */
  trace?: StoredTrace;
}

export const MAX_HISTORY = 500;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_TRACED_HISTORY = 50;

/**
 * Readable rhythm of a step pattern as note values — w h q 8 16, "." dotted, "r" rest,
 * ">" accent, triplet groups as "3[8 8r 8]". A measure that repeats one whole-beat cell is
 * written once with its count, e.g. "4× >8 16 16"; otherwise every value is listed.
 */
export function patternString(steps: readonly boolean[], subdivision: number, accents?: readonly boolean[]): string {
  const entries = fromSteps(steps, subdivision);
  const unit = TICKS_PER_BEAT / subdivision;
  const beats = steps.length / subdivision;
  // Each beat's values, so repeated cells can be found (fromSteps never crosses a beat).
  const perBeat: string[][] = Array.from({ length: beats }, () => []);
  let pos = 0;
  for (let i = 0; i < entries.length; ) {
    const start = pos;
    const size = entries[i].tuplet ? 3 : 1;
    const tokens: string[] = [];
    for (const e of entries.slice(i, i + size)) {
      tokens.push(entryToken(!e.rest && accents?.[pos / unit] ? { ...e, accent: true } : e));
      pos += e.ticks;
    }
    const text = tokens.join(' ');
    perBeat[Math.floor(start / TICKS_PER_BEAT)].push(size === 3 ? `3[${text}]` : text);
    i += size;
  }
  const beatTexts = perBeat.map((b) => b.join(' '));
  for (let cell = 1; cell < beatTexts.length; cell++) {
    if (beatTexts.length % cell !== 0) continue;
    if (beatTexts.every((t, i) => t === beatTexts[i % cell])) {
      return `${beatTexts.length / cell}× ${beatTexts.slice(0, cell).join(' ')}`;
    }
  }
  return beatTexts.join(' ');
}

export function makeHistoryEntry(
  config: SessionConfig,
  summary: Summary,
  date: Date,
  endedEarly: boolean,
  applied: AppliedOffset,
  extras: Pick<HistoryEntry, 'lengthLabel' | 'dropMeasure' | 'returnMeasure'> = {},
): HistoryEntry {
  const trace = traceFromSummary(summary, config);
  const evenness = analyzeIntensity(trace)?.evennessPct ?? null;
  return {
    id: crypto.randomUUID(),
    date: date.toISOString(),
    bpm: config.bpm,
    beatsPerMeasure: config.beatsPerMeasure,
    subdivision: config.subdivision,
    pattern: patternString(config.steps, config.subdivision, config.accents),
    toleranceMs: config.toleranceMs,
    endedEarly,
    totalExpected: summary.totalExpected,
    perfect: summary.perfect,
    early: summary.early,
    late: summary.late,
    missed: summary.missed,
    extra: summary.extra,
    measuresPlayed: summary.measuresPlayed,
    meanAbsDeviationMs: summary.meanAbsDeviationMs,
    percent: { ...summary.percent },
    inputKind: applied.kind,
    offsetMs: applied.offsetMs,
    ...(config.lengthMeasures === undefined ? {} : { lengthMeasures: config.lengthMeasures }),
    ...extras,
    ...(evenness === null ? {} : { evennessPct: Math.round(evenness * 10) / 10 }),
    trace: encodeTrace(trace),
  };
}

/** Settings that make two sessions comparable: tempo, pattern, meter and length. */
export type CompareKey = Pick<HistoryEntry, 'bpm' | 'pattern' | 'beatsPerMeasure' | 'lengthMeasures'>;

export const compareKey = (config: SessionConfig): CompareKey => ({
  bpm: config.bpm,
  pattern: patternString(config.steps, config.subdivision, config.accents),
  beatsPerMeasure: config.beatsPerMeasure,
  lengthMeasures: config.lengthMeasures,
});

export const sameSettings = (entry: HistoryEntry, key: CompareKey): boolean =>
  entry.bpm === key.bpm &&
  entry.pattern === key.pattern &&
  entry.beatsPerMeasure === key.beatsPerMeasure &&
  entry.lengthMeasures === key.lengthMeasures;

/** The offset a saved session applied, or null for entries saved before it was recorded. */
export function entryOffset(entry: HistoryEntry): AppliedOffset | null {
  const { inputKind: kind, offsetMs } = entry;
  return kind === undefined || offsetMs === undefined ? null : { kind, offsetMs };
}

function encodeTrace(t: SessionTrace): StoredTrace {
  return {
    steps: t.stepsPerMeasure,
    hits: t.hits.map((h) => {
      const base: [number, number, number, ResultCode] = [h.measure, h.step, Math.round(h.deviationMs), RESULT_CODE[h.result]];
      return h.velocity === undefined ? base : [...base, h.velocity];
    }),
    missed: t.missed.map((m) => [m.measure, m.step]),
    ...(t.accents ? { accents: t.accents.flatMap((on, step) => (on ? [step] : [])) } : {}),
  };
}

/** The chartable trace of a history entry, or null for entries saved without per-hit data. */
export function entryTrace(entry: HistoryEntry): SessionTrace | null {
  const t = entry.trace;
  if (!t) return null;
  return {
    stepsPerMeasure: t.steps,
    toleranceMs: entry.toleranceMs,
    hits: t.hits.map(([measure, step, deviationMs, code, velocity]) => ({
      measure,
      step,
      deviationMs,
      result: CODE_RESULT[code],
      ...(velocity === undefined ? {} : { velocity }),
    })),
    missed: t.missed.map(([measure, step]) => ({ measure, step })),
    ...(t.accents ? { accents: Array.from({ length: t.steps }, (_, step) => t.accents?.includes(step) === true) } : {}),
  };
}

function isNumberTuple(v: unknown, len: number): v is unknown[] {
  return Array.isArray(v) && v.length >= len && v.slice(0, len).every((n) => Number.isFinite(n));
}

function isStoredTrace(v: unknown): v is StoredTrace {
  if (typeof v !== 'object' || v === null) return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.steps === 'number' &&
    t.steps >= 1 &&
    Array.isArray(t.hits) &&
    t.hits.every(
      (h) =>
        isNumberTuple(h, 3) &&
        typeof h[3] === 'string' &&
        Object.hasOwn(CODE_RESULT, h[3]) &&
        (h[4] === undefined || (Number.isInteger(h[4]) && (h[4] as number) >= 1 && (h[4] as number) <= MAX_VELOCITY)),
    ) &&
    Array.isArray(t.missed) &&
    t.missed.every((m) => isNumberTuple(m, 2)) &&
    (t.accents === undefined ||
      (Array.isArray(t.accents) && t.accents.every((s) => Number.isInteger(s) && s >= 0 && s < (t.steps as number))))
  );
}

const NUMERIC_KEYS = [
  'bpm',
  'beatsPerMeasure',
  'subdivision',
  'toleranceMs',
  'totalExpected',
  'perfect',
  'early',
  'late',
  'missed',
  'extra',
  'measuresPlayed',
  'meanAbsDeviationMs',
] as const;

function isEntry(v: unknown): v is HistoryEntry {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  if (typeof o.date !== 'string' || Number.isNaN(Date.parse(o.date))) return false;
  if (typeof o.pattern !== 'string' || typeof o.endedEarly !== 'boolean') return false;
  if (!NUMERIC_KEYS.every((k) => typeof o[k] === 'number' && Number.isFinite(o[k]))) return false;
  const p = o.percent;
  if (typeof p !== 'object' || p === null) return false;
  const pr = p as Record<string, unknown>;
  return ['perfect', 'early', 'late', 'missed'].every((k) => typeof pr[k] === 'number');
}

/** Parses stored history, dropping malformed entries. Returns newest first. */
export function parseHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter(isEntry)
    .map((e) => {
      if (e.trace === undefined || isStoredTrace(e.trace)) return e;
      const { trace: _corrupt, ...rest } = e;
      return rest;
    })
    .map((e) => {
      const absent = e.inputKind === undefined && e.offsetMs === undefined;
      if (absent || (INPUT_KINDS.includes(e.inputKind as InputKind) && Number.isFinite(e.offsetMs))) return e;
      const { inputKind: _kind, offsetMs: _offset, ...rest } = e;
      return rest;
    })
    .map((e) => {
      if (e.id === undefined || (typeof e.id === 'string' && UUID.test(e.id))) return e;
      const { id: _id, ...rest } = e;
      return rest;
    })
    .map((e) => {
      const ev = e.evennessPct;
      if (ev === undefined || (typeof ev === 'number' && ev >= 0 && ev <= 100)) return e;
      const { evennessPct: _evenness, ...rest } = e;
      return rest;
    })
    .map((e) => {
      const { lengthMeasures: length, lengthLabel: label, dropMeasure: drop, returnMeasure: back, ...rest } = e;
      if (length === undefined && label === undefined && drop === undefined && back === undefined) return e;
      if (typeof length !== 'number' || !Number.isInteger(length) || length < 1) return rest;
      const validDrop = typeof drop === 'number' && Number.isInteger(drop) && drop >= 0 && drop < length;
      const validBack = validDrop && typeof back === 'number' && Number.isInteger(back) && back > drop && back < length;
      return {
        ...rest,
        lengthMeasures: length,
        ...(typeof label === 'string' ? { lengthLabel: label } : {}),
        ...(validDrop ? { dropMeasure: drop } : {}),
        ...(validBack ? { returnMeasure: back } : {}),
      };
    })
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

/**
 * Prepends an entry (newest first), capping the list length and keeping per-hit
 * data only on the newest `maxTraced` entries to stay within storage limits.
 */
export function addHistoryEntry(
  list: readonly HistoryEntry[],
  entry: HistoryEntry,
  max = MAX_HISTORY,
  maxTraced = MAX_TRACED_HISTORY,
): HistoryEntry[] {
  return [entry, ...list].slice(0, max).map((e, i) => {
    if (i < maxTraced || e.trace === undefined) return e;
    const { trace: _stripped, ...rest } = e;
    return rest;
  });
}
