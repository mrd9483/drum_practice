import { MAX_BEATS, subdivisionLabel } from './config';
import { UUID } from './history';
import { isValidEntryList, parseEntries, toSteps, type NoteEntry } from './notation/pattern';
import { COUNT_IN_OPTIONS, LENGTH_OPTIONS } from './prefs';
import { isVoiceId, type VoiceId } from './sounds';

/** Everything needed to reproduce a practice setup. */
export interface SetupSnapshot {
  bpm: number;
  beatsPerMeasure: number;
  toleranceMs: number;
  silenceMeasures: number;
  /** Snare line of the one-measure pattern (notation entries). */
  snare: NoteEntry[];
  /** Hi-hat line; [] when the pattern has none. */
  hihat: NoteEntry[];
  /** Kick (bass drum pedal) line; [] when the pattern has none. */
  kick: NoteEntry[];
  /** One of LENGTH_OPTIONS seconds in src/prefs.ts; 0 = until the player stops. */
  lengthSeconds: number;
  /** One of COUNT_IN_OPTIONS (measures). */
  countIn: number;
  metronome: boolean;
  voice: VoiceId;
  dropOut: boolean;
}

/** An ordered list of setups played back to back with a rest countdown between them. */
export interface LessonPlan {
  /** UUID (crypto.randomUUID in the browser). */
  id: string;
  /** 1..MAX_PLAN_NAME chars after trim. */
  name: string;
  /** Rest between steps, seconds, integer 0..MAX_REST_SECONDS (default DEFAULT_REST_SECONDS). */
  restSeconds: number;
  /** 1..MAX_PLAN_STEPS steps. */
  steps: SetupSnapshot[];
  /** ISO date; newest wins when merging. */
  updatedAt: string;
}

export const MAX_PLAN_STEPS = 30;
export const MAX_PLAN_NAME = 80;
export const MAX_REST_SECONDS = 120;
export const DEFAULT_REST_SECONDS = 10;
export const MIN_BPM = 20;
export const MAX_BPM = 400;
/** Bounds stored and uploaded payloads; a valid measure line never comes close. */
const MAX_LINE_ENTRIES = 200;

const isNumberIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isIntegerIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && isNumberIn(v, min, max);
const hasNote = (entries: readonly NoteEntry[]): boolean => entries.some((e) => !e.rest);

function parseLine(data: unknown, beats: number): NoteEntry[] | null {
  if (!Array.isArray(data) || data.length > MAX_LINE_ENTRIES) return null;
  const entries = parseEntries(data);
  return entries && isValidEntryList(entries, beats) ? entries : null;
}

/** Validates one stored or uploaded setup; null if anything is out of the app's ranges. Unknown keys are dropped. */
export function parseSnapshot(data: unknown): SetupSnapshot | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  const { bpm, beatsPerMeasure, toleranceMs, silenceMeasures, lengthSeconds, countIn, metronome, voice, dropOut } = d;
  if (!isNumberIn(bpm, MIN_BPM, MAX_BPM)) return null;
  if (!isIntegerIn(beatsPerMeasure, 1, MAX_BEATS)) return null;
  if (!isNumberIn(toleranceMs, 1, Infinity)) return null;
  if (!isIntegerIn(silenceMeasures, 1, Infinity)) return null;
  if (typeof lengthSeconds !== 'number' || !LENGTH_OPTIONS.some((o) => o.seconds === lengthSeconds)) return null;
  if (typeof countIn !== 'number' || !COUNT_IN_OPTIONS.includes(countIn)) return null;
  if (typeof metronome !== 'boolean' || typeof dropOut !== 'boolean' || !isVoiceId(voice)) return null;
  // Plans saved before the hi-hat line called the snare line `hands`; a missing hi-hat line is empty.
  const snare = parseLine(d.snare ?? d.hands, beatsPerMeasure);
  const hihat = d.hihat === undefined ? [] : parseLine(d.hihat, beatsPerMeasure);
  const kick = parseLine(d.kick, beatsPerMeasure);
  if (!snare || !hihat || !kick || !(hasNote(snare) || hasNote(hihat) || hasNote(kick))) return null;
  return {
    bpm,
    beatsPerMeasure,
    toleranceMs,
    silenceMeasures,
    snare,
    hihat,
    kick,
    lengthSeconds,
    countIn,
    metronome,
    voice,
    dropOut,
  };
}

/** Validates a single plan (also used by the API); null if malformed. The name comes back trimmed. */
export function parsePlan(data: unknown): LessonPlan | null {
  if (typeof data !== 'object' || data === null) return null;
  const { id, name, restSeconds, steps, updatedAt } = data as Record<string, unknown>;
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_PLAN_NAME) return null;
  if (!isIntegerIn(restSeconds, 0, MAX_REST_SECONDS)) return null;
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) return null;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_PLAN_STEPS) return null;
  const parsed: SetupSnapshot[] = [];
  for (const s of steps) {
    const snapshot = parseSnapshot(s);
    if (!snapshot) return null;
    parsed.push(snapshot);
  }
  return { id, name: trimmed, restSeconds, steps: parsed, updatedAt };
}

/** Stored or downloaded plans (a JSON array); malformed plans are dropped, corrupt data yields []. */
export function parsePlans(raw: string | null): LessonPlan[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.flatMap((d) => parsePlan(d) ?? []);
}

/**
 * A tempo ladder: `count` copies of `base` (1..MAX_PLAN_STEPS) at `startBpm + i × stepBpm`
 * (the step may be negative), each tempo clamped to MIN_BPM..MAX_BPM.
 */
export function tempoSteps(base: SetupSnapshot, startBpm: number, stepBpm: number, count: number): SetupSnapshot[] {
  const n = Math.min(MAX_PLAN_STEPS, Math.max(1, Math.floor(count) || 1));
  return Array.from({ length: n }, (_, i) => ({
    ...base,
    snare: [...base.snare],
    hihat: [...base.hihat],
    kick: [...base.kick],
    bpm: Math.min(MAX_BPM, Math.max(MIN_BPM, startBpm + i * stepBpm)),
  }));
}

/** Short one-liner, e.g. "100 BPM · 4/4 · 8ths + hi-hat + kick · 2 min" (the rhythm is the snare line's). */
export function describeStep(s: SetupSnapshot): string {
  const extras = [hasNote(s.hihat) && 'hi-hat', hasNote(s.kick) && 'kick'].filter((x): x is string => Boolean(x));
  const pattern = hasNote(s.snare)
    ? [subdivisionLabel(toSteps(s.snare, s.beatsPerMeasure).subdivision), ...extras].join(' + ')
    : `${extras.map((x, i) => (i === 0 ? x[0].toUpperCase() + x.slice(1) : x)).join(' + ')} only`;
  const length = s.lengthSeconds === 0 ? 'until you stop' : LENGTH_OPTIONS.find((o) => o.seconds === s.lengthSeconds)?.label;
  return [`${s.bpm} BPM`, `${s.beatsPerMeasure}/4`, pattern, length].filter(Boolean).join(' · ');
}

/** Every plan from both lists, once per id: the one with the newer updatedAt (the cloud's on a tie), sorted by name. */
export function mergePlans(cloud: readonly LessonPlan[], local: readonly LessonPlan[]): LessonPlan[] {
  const byId = new Map<string, LessonPlan>();
  for (const plan of [...cloud, ...local]) {
    const seen = byId.get(plan.id);
    if (!seen || Date.parse(plan.updatedAt) > Date.parse(seen.updatedAt)) byId.set(plan.id, plan);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
