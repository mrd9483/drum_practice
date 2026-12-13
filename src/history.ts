import type { AppliedOffset } from './calibration';
import type { ExtraVoice, SessionConfig, Summary } from './engine';
import { INPUT_KINDS, type InputKind } from './input';
import {
  DRUMS,
  MAX_VELOCITY,
  analyzeKitIntensity,
  traceFromSummary,
  type Drum,
  type NotePos,
  type SessionTrace,
  type TraceResult,
} from './analysis';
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
  /** Indices into `hits` of hi-hat / kick hits; absent when none (the rest are snare). */
  hihatHits?: number[];
  kickHits?: number[];
  /** Indices into `missed` of hi-hat / kick notes; absent when none were missed. */
  hihatMissed?: number[];
  kickMissed?: number[];
}

const VOICE_INDEX_KEYS: Record<ExtraVoice, { hits: 'hihatHits' | 'kickHits'; missed: 'hihatMissed' | 'kickMissed' }> = {
  hihat: { hits: 'hihatHits', missed: 'hihatMissed' },
  kick: { hits: 'kickHits', missed: 'kickMissed' },
};
const EXTRA_VOICES = Object.keys(VOICE_INDEX_KEYS) as ExtraVoice[];

/** The lesson plan a session was played in. */
export interface PlanTag {
  id: string;
  name: string;
  /** One play-through of the plan; its sessions share it. */
  run: string;
  /** 0-based step index, of `steps`. */
  step: number;
  steps: number;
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
  /**
   * Intensity evenness (0–100) per drum, for each drum of a MIDI session with enough hits;
   * absent when none had. Sessions saved before the hi-hat and kick lines had one score
   * (`evennessPct`), which is read as the snare's.
   */
  evenness?: Partial<Record<Drum, number>>;
  /** Per-hit data; absent on old entries and stripped beyond the newest MAX_TRACED_HISTORY. */
  trace?: StoredTrace;
  /** Set when the session was a step of a lesson plan. */
  plan?: PlanTag;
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

/**
 * The pattern of a config as text: the snare line, then " | hi-hat …" and " | kick …" for
 * those lines, e.g. "2× qr q | hi-hat 4× 8 8 | kick 2× q qr". An empty snare line is left out.
 */
export function configPattern(
  config: Pick<SessionConfig, 'steps' | 'subdivision' | 'accents' | 'hihatSteps' | 'kickSteps'>,
): string {
  const parts: string[] = [];
  if (config.steps.some(Boolean) || !(config.hihatSteps?.some(Boolean) || config.kickSteps?.some(Boolean))) {
    parts.push(patternString(config.steps, config.subdivision, config.accents));
  }
  for (const [name, steps] of [
    ['hi-hat', config.hihatSteps],
    ['kick', config.kickSteps],
  ] as const) {
    if (steps?.some(Boolean)) parts.push(`${name} ${patternString(steps, config.subdivision)}`);
  }
  return parts.join(' | ');
}

export function makeHistoryEntry(
  config: SessionConfig,
  summary: Summary,
  date: Date,
  endedEarly: boolean,
  applied: AppliedOffset,
  extras: Pick<HistoryEntry, 'lengthLabel' | 'dropMeasure' | 'returnMeasure' | 'plan'> = {},
): HistoryEntry {
  const trace = traceFromSummary(summary, config);
  const intensity = analyzeKitIntensity(trace);
  const evenness: Partial<Record<Drum, number>> = {};
  for (const drum of DRUMS) {
    const value = intensity[drum]?.evennessPct;
    if (value != null) evenness[drum] = Math.round(value * 10) / 10;
  }
  return {
    id: crypto.randomUUID(),
    date: date.toISOString(),
    bpm: config.bpm,
    beatsPerMeasure: config.beatsPerMeasure,
    subdivision: config.subdivision,
    pattern: configPattern(config),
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
    ...(Object.keys(evenness).length === 0 ? {} : { evenness }),
    trace: encodeTrace(trace),
  };
}

/** Settings that make two sessions comparable: tempo, pattern, meter and length. */
export type CompareKey = Pick<HistoryEntry, 'bpm' | 'pattern' | 'beatsPerMeasure' | 'lengthMeasures'>;

export const compareKey = (config: SessionConfig): CompareKey => ({
  bpm: config.bpm,
  pattern: configPattern(config),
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
    ...voiceIndices(t),
  };
}

/** The hi-hat and kick index lists of a trace (only the non-empty ones). */
function voiceIndices(t: SessionTrace): Partial<StoredTrace> {
  const out: Partial<StoredTrace> = {};
  for (const voice of EXTRA_VOICES) {
    const keys = VOICE_INDEX_KEYS[voice];
    const hits = t.hits.flatMap((p, i) => (p.voice === voice ? [i] : []));
    const missed = t.missed.flatMap((p: NotePos, i) => (p.voice === voice ? [i] : []));
    if (hits.length) out[keys.hits] = hits;
    if (missed.length) out[keys.missed] = missed;
  }
  return out;
}

/** The chartable trace of a history entry, or null for entries saved without per-hit data. */
export function entryTrace(entry: HistoryEntry): SessionTrace | null {
  const t = entry.trace;
  if (!t) return null;
  // Voice per hit / missed note index; anything not listed is on the snare line.
  const hitVoice = new Map<number, ExtraVoice>();
  const missedVoice = new Map<number, ExtraVoice>();
  for (const voice of EXTRA_VOICES) {
    for (const i of t[VOICE_INDEX_KEYS[voice].hits] ?? []) hitVoice.set(i, voice);
    for (const i of t[VOICE_INDEX_KEYS[voice].missed] ?? []) missedVoice.set(i, voice);
  }
  const voiceAt = (map: Map<number, ExtraVoice>, i: number) => {
    const voice = map.get(i);
    return voice ? { voice } : {};
  };
  return {
    stepsPerMeasure: t.steps,
    toleranceMs: entry.toleranceMs,
    hits: t.hits.map(([measure, step, deviationMs, code, velocity], i) => ({
      measure,
      step,
      deviationMs,
      result: CODE_RESULT[code],
      ...(velocity === undefined ? {} : { velocity }),
      ...voiceAt(hitVoice, i),
    })),
    missed: t.missed.map(([measure, step], i) => ({ measure, step, ...voiceAt(missedVoice, i) })),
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
      (Array.isArray(t.accents) && t.accents.every((s) => Number.isInteger(s) && s >= 0 && s < (t.steps as number)))) &&
    EXTRA_VOICES.every(
      (v) =>
        isIndexList(t[VOICE_INDEX_KEYS[v].hits], (t.hits as unknown[]).length) &&
        isIndexList(t[VOICE_INDEX_KEYS[v].missed], (t.missed as unknown[]).length),
    )
  );
}

/** Absent, or ascending distinct indices below `length`. */
function isIndexList(v: unknown, length: number): boolean {
  return (
    v === undefined ||
    (Array.isArray(v) && v.every((i, k) => Number.isInteger(i) && i >= 0 && i < length && (k === 0 || i > v[k - 1])))
  );
}

function isPlanTag(v: unknown): v is PlanTag {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    UUID.test(p.id) &&
    typeof p.run === 'string' &&
    UUID.test(p.run) &&
    typeof p.name === 'string' &&
    p.name.length <= 80 &&
    Number.isInteger(p.steps) &&
    (p.steps as number) >= 1 &&
    Number.isInteger(p.step) &&
    (p.step as number) >= 0 &&
    (p.step as number) < (p.steps as number)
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
      if (e.plan === undefined || isPlanTag(e.plan)) return e;
      const { plan: _invalid, ...rest } = e;
      return rest;
    })
    .map((e) => {
      // Older sessions stored one score, the snare line's; anything malformed is dropped.
      const { evennessPct: legacy, evenness: raw, ...rest } = e as HistoryEntry & { evennessPct?: unknown };
      const isPct = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 100;
      const evenness: Partial<Record<Drum, number>> = {};
      if (typeof raw === 'object' && raw !== null) {
        for (const drum of DRUMS) if (isPct((raw as Record<string, unknown>)[drum])) evenness[drum] = raw[drum] as number;
      } else if (isPct(legacy)) {
        evenness.snare = legacy;
      }
      return Object.keys(evenness).length === 0 ? rest : { ...rest, evenness };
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
