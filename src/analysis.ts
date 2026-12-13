import type { ExtraVoice, HitResult, SessionConfig, Summary } from './engine';

/** 'anchor' = the unscored first hit that sets the grid (deviation is 0 by definition). */
export type TraceResult = HitResult | 'anchor';

export interface NotePos {
  measure: number;
  step: number;
  /** The hi-hat or kick line; absent for the snare line. */
  voice?: ExtraVoice;
}

export interface TraceHit extends NotePos {
  deviationMs: number;
  result: TraceResult;
  /** MIDI velocity 1–127; absent for keyboard/TAP hits. */
  velocity?: number;
}

/** Everything needed to chart a session's timing. Measures are 0-based. */
export interface SessionTrace {
  stepsPerMeasure: number;
  toleranceMs: number;
  hits: TraceHit[];
  missed: NotePos[];
  /** Accented steps (index = step within the measure); absent when the pattern has none. */
  accents?: boolean[];
}

export type DriftVerdict = 'steady' | 'dragging' | 'rushing' | 'insufficient';

export const VERDICT_LABEL: Record<DriftVerdict, string> = {
  steady: 'Steady',
  dragging: 'Drifting later (dragging) toward the end',
  rushing: 'Drifting earlier (rushing) toward the end',
  insufficient: 'Not enough hits',
};

export interface MeasureMean {
  measure: number;
  meanMs: number;
  count: number;
}

export interface DriftAnalysis {
  verdict: DriftVerdict;
  scoredHits: number;
  /** Least-squares slope of deviation vs position; null when there are too few hits. */
  slopeMsPerMeasure: number | null;
  firstThirdMeanMs: number | null;
  lastThirdMeanMs: number | null;
  /** lastThirdMeanMs - firstThirdMeanMs. */
  differenceMs: number | null;
  thresholdMs: number;
  perMeasure: MeasureMean[];
}

export const MIN_HITS_FOR_VERDICT = 6;
export const ROLLING_WINDOW = 8;

/** Musical position in measures, e.g. measure 2 step 4 of 8 → 2.5. */
export const position = (p: NotePos, stepsPerMeasure: number): number =>
  p.measure + p.step / stepsPerMeasure;

export const isScored = (h: TraceHit): boolean =>
  h.result === 'perfect' || h.result === 'early' || h.result === 'late';

/** Scored hits ordered by musical position. */
export function scoredHits(trace: SessionTrace): TraceHit[] {
  const s = trace.stepsPerMeasure;
  return trace.hits.filter(isScored).sort((a, b) => position(a, s) - position(b, s));
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

/** Least-squares slope of ys over xs; 0 when xs have no spread. */
export function regressionSlope(xs: readonly number[], ys: readonly number[]): number {
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** Trailing mean over up to `window` values ending at each index. */
export function rollingAverage(values: readonly number[], window = ROLLING_WINDOW): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= window) sum -= values[i - window];
    out.push(sum / Math.min(i + 1, window));
  }
  return out;
}

/** Mean deviation of scored hits per measure, ascending by measure. */
export function perMeasureMeans(hits: readonly TraceHit[]): MeasureMean[] {
  const groups = new Map<number, { sum: number; count: number }>();
  for (const h of hits) {
    if (!isScored(h)) continue;
    const g = groups.get(h.measure) ?? { sum: 0, count: 0 };
    g.sum += h.deviationMs;
    g.count++;
    groups.set(h.measure, g);
  }
  return [...groups]
    .sort(([a], [b]) => a - b)
    .map(([measure, g]) => ({ measure, meanMs: g.sum / g.count, count: g.count }));
}

export function analyzeDrift(trace: SessionTrace): DriftAnalysis {
  const hits = scoredHits(trace);
  const thresholdMs = Math.max(5, trace.toleranceMs / 3);
  const perMeasure = perMeasureMeans(hits);
  if (hits.length < MIN_HITS_FOR_VERDICT) {
    return {
      verdict: 'insufficient',
      scoredHits: hits.length,
      slopeMsPerMeasure: null,
      firstThirdMeanMs: null,
      lastThirdMeanMs: null,
      differenceMs: null,
      thresholdMs,
      perMeasure,
    };
  }
  const devs = hits.map((h) => h.deviationMs);
  const third = Math.floor(hits.length / 3);
  const firstThirdMeanMs = mean(devs.slice(0, third));
  const lastThirdMeanMs = mean(devs.slice(devs.length - third));
  const differenceMs = lastThirdMeanMs - firstThirdMeanMs;
  const verdict: DriftVerdict =
    differenceMs > thresholdMs ? 'dragging' : differenceMs < -thresholdMs ? 'rushing' : 'steady';
  return {
    verdict,
    scoredHits: hits.length,
    slopeMsPerMeasure: regressionSlope(
      hits.map((h) => position(h, trace.stepsPerMeasure)),
      devs,
    ),
    firstThirdMeanMs,
    lastThirdMeanMs,
    differenceMs,
    thresholdMs,
    perMeasure,
  };
}

/** Top of the MIDI velocity range. */
export const MAX_VELOCITY = 127;

/** A drum of the kit: the line a hit or note is on. */
export type Drum = 'hihat' | 'snare' | 'kick';
/** Kit order, top of the staff to bottom. */
export const DRUMS: readonly Drum[] = ['hihat', 'snare', 'kick'];
export const DRUM_NAME: Record<Drum, string> = { hihat: 'Hi-hat', snare: 'Snare', kick: 'Kick' };
/** The drum of a hit or note: its voice tag, or the snare when untagged. */
export const drumOf = (p: { voice?: ExtraVoice }): Drum => p.voice ?? 'snare';

export type IntensityVerdict = 'steady' | 'fading' | 'building' | 'insufficient';

export const INTENSITY_VERDICT_LABEL: Record<IntensityVerdict, string> = {
  steady: 'no fading or building',
  fading: 'getting softer toward the end',
  building: 'getting louder toward the end',
  insufficient: 'not enough hits',
};

/** One hit's intensity; accented and other hits are each judged against their own average. */
export interface IntensitySample {
  velocity: number;
  accent: boolean;
}

/**
 * Each sample's level relative to the average of its own group (accents / other notes), in
 * %: +10 = 10% harder than that group's average. Accents are meant to be louder, so judging
 * them against the other notes would count every accent as uneven; how much louder they
 * are is reported, not scored.
 */
export function relativeLevels(samples: readonly IntensitySample[]): number[] {
  const groupMean = (accent: boolean): number =>
    mean(samples.filter((s) => s.accent === accent).map((s) => s.velocity));
  const accentMean = groupMean(true);
  const otherMean = groupMean(false);
  return samples.map((s) => (s.velocity / (s.accent ? accentMean : otherMean) - 1) * 100);
}

const evennessOf = (levels: readonly number[]): number =>
  Math.max(0, 100 - Math.sqrt(mean(levels.map((l) => l * l))));

/**
 * 100 − RMS of the relative levels, floored at 0: every hit at its group's average scores
 * 100; a spread of ±10% around it scores 90. Needs at least one sample.
 */
export function evennessPct(samples: readonly IntensitySample[]): number {
  return evennessOf(relativeLevels(samples));
}

/** Start-to-end change of relative levels (see relativeLevels), in % of the group's average. */
export interface IntensityTrend {
  /** Mean level of the first / last third of the hits. */
  firstThirdPct: number;
  lastThirdPct: number;
  /** lastThirdPct − firstThirdPct. */
  changePct: number;
}

function trendOf(levels: readonly number[]): IntensityTrend {
  const third = Math.floor(levels.length / 3);
  const firstThirdPct = mean(levels.slice(0, third));
  const lastThirdPct = mean(levels.slice(levels.length - third));
  return { firstThirdPct, lastThirdPct, changePct: lastThirdPct - firstThirdPct };
}

/** Intensity of one group of hits (accents or the other notes). */
export interface GroupIntensity {
  hits: number;
  mean: number;
  /** Population standard deviation. */
  spread: number;
  /** null below MIN_HITS_FOR_VERDICT hits in the group. */
  trend: IntensityTrend | null;
}

function groupIntensity(points: readonly IntensityPoint[]): GroupIntensity | null {
  if (points.length === 0) return null;
  const vs = points.map((p) => p.hit.velocity as number);
  const m = mean(vs);
  return {
    hits: vs.length,
    mean: m,
    spread: Math.sqrt(mean(vs.map((v) => (v - m) ** 2))),
    trend: points.length < MIN_HITS_FOR_VERDICT ? null : trendOf(points.map((p) => p.levelPct)),
  };
}

export interface IntensityAnalysis {
  verdict: IntensityVerdict;
  /**
   * Which group the fading/building verdict is about: the group whose level changed most.
   * null when the pattern doesn't mix accents and other notes (then all hits are one group).
   */
  verdictGroup: 'accents' | 'others' | null;
  /** Hits with an intensity: scored hits and the anchor; extras (flams, doubles) are left out. */
  hits: number;
  /** Unaccented / accented hits; null for a group with no hits. */
  others: GroupIntensity | null;
  accents: GroupIntensity | null;
  /** null below MIN_HITS_FOR_VERDICT. */
  evennessPct: number | null;
  /** |trend change| beyond this counts as fading / building. */
  thresholdPct: number;
}

/** A hit with an intensity, whether its note is accented, and its level vs its group's average. */
export interface IntensityPoint {
  hit: TraceHit;
  accent: boolean;
  levelPct: number;
}

/**
 * One drum's hits carrying an intensity, extras excluded, ordered by musical position, with
 * their relative levels. Each drum is measured on its own: a pedal or a hi-hat naturally sits
 * at a different level from the snare. Accents are the snare line's.
 */
export function intensityPoints(trace: SessionTrace, drum: Drum = 'snare'): IntensityPoint[] {
  const s = trace.stepsPerMeasure;
  const hits = trace.hits
    .filter((h) => h.velocity !== undefined && h.result !== 'extra' && drumOf(h) === drum)
    .sort((a, b) => position(a, s) - position(b, s));
  const samples = hits.map((h) => ({ velocity: h.velocity as number, accent: drum === 'snare' && trace.accents?.[h.step] === true }));
  const levels = relativeLevels(samples);
  return hits.map((hit, i) => ({ hit, accent: samples[i].accent, levelPct: levels[i] }));
}

/**
 * Evenness and trend of one drum's hit intensity; null when none of its hits has one
 * (keyboard/TAP sessions, or a drum the pattern doesn't have). The trend is judged per group,
 * so other notes fading under steady accents still shows.
 */
export function analyzeIntensity(trace: SessionTrace, drum: Drum = 'snare'): IntensityAnalysis | null {
  const points = intensityPoints(trace, drum);
  if (points.length === 0) return null;
  const others = groupIntensity(points.filter((p) => !p.accent));
  const accents = groupIntensity(points.filter((p) => p.accent));
  const overallMean = mean(points.map((p) => p.hit.velocity as number));
  // 8%, but at least 5 velocity steps so soft playing isn't judged on MIDI noise.
  const thresholdPct = Math.max(8, (5 / overallMean) * 100);
  const base = { hits: points.length, others, accents, thresholdPct };
  if (points.length < MIN_HITS_FOR_VERDICT) {
    return { ...base, verdict: 'insufficient', verdictGroup: null, evennessPct: null };
  }
  const levels = points.map((p) => p.levelPct);
  const groups = (
    [
      ['accents', accents?.trend],
      ['others', others?.trend],
    ] as const
  ).filter((g): g is readonly ['accents' | 'others', IntensityTrend] => g[1] != null);
  // Both groups too small for their own trend: fall back to all hits together.
  const [group, trend] = groups.length
    ? groups.reduce((a, b) => (Math.abs(b[1].changePct) > Math.abs(a[1].changePct) ? b : a))
    : [null, trendOf(levels)];
  const change = trend.changePct;
  return {
    ...base,
    verdict: change < -thresholdPct ? 'fading' : change > thresholdPct ? 'building' : 'steady',
    verdictGroup: accents && others ? group : null,
    evennessPct: evennessOf(levels),
  };
}

/** Intensity of every drum with velocity data, keyed by drum (kit order). */
export function analyzeKitIntensity(trace: SessionTrace): Partial<Record<Drum, IntensityAnalysis>> {
  const out: Partial<Record<Drum, IntensityAnalysis>> = {};
  for (const drum of DRUMS) {
    const a = analyzeIntensity(trace, drum);
    if (a) out[drum] = a;
  }
  return out;
}

/**
 * Kick vs hands (snare and hi-hat together) timing: each part's average deviation (late
 * positive) and how far the kick sits from the hands; per-line hands averages when both played.
 */
export interface KickComparison {
  handsMeanMs: number;
  kickMeanMs: number;
  /** Set when the pattern had both hands lines with enough hits each. */
  snareMeanMs: number | null;
  hihatMeanMs: number | null;
  /** kickMeanMs − handsMeanMs: positive when the kick lands later than the hands. */
  differenceMs: number;
  /** Within this many ms the two lines count as together. */
  thresholdMs: number;
  handsHits: number;
  kickHits: number;
}

/** Below this, a kick-vs-hands difference is too small to call. */
export const KICK_TOGETHER_MS = 8;

/** Null unless both lines have enough scored hits to compare. */
export function compareKick(trace: SessionTrace): KickComparison | null {
  const scored = trace.hits.filter(isScored);
  const devs = (keep: (h: TraceHit) => boolean): number[] => scored.filter(keep).map((h) => h.deviationMs);
  const kick = devs((h) => h.voice === 'kick');
  const hands = devs((h) => h.voice !== 'kick');
  if (kick.length < MIN_HITS_FOR_VERDICT || hands.length < MIN_HITS_FOR_VERDICT) return null;
  const snare = devs((h) => h.voice === undefined);
  const hihat = devs((h) => h.voice === 'hihat');
  const both = snare.length >= MIN_HITS_FOR_VERDICT && hihat.length >= MIN_HITS_FOR_VERDICT;
  const handsMeanMs = mean(hands);
  const kickMeanMs = mean(kick);
  return {
    handsMeanMs,
    kickMeanMs,
    snareMeanMs: both ? mean(snare) : null,
    hihatMeanMs: both ? mean(hihat) : null,
    differenceMs: kickMeanMs - handsMeanMs,
    thresholdMs: KICK_TOGETHER_MS,
    handsHits: hands.length,
    kickHits: kick.length,
  };
}

/** Result counts over one part of a session. */
export interface PartStats {
  totalExpected: number;
  /** Includes the anchor hit, as in the session summary. */
  perfect: number;
  early: number;
  late: number;
  missed: number;
  extra: number;
  percent: { perfect: number; early: number; late: number; missed: number };
  /** Over perfect/early/late hits, excluding the anchor; 0 without any. */
  meanAbsDeviationMs: number;
}

/** Where a session's metronome dropped out and, if it did, where the click came back. */
export interface Dropout {
  dropMeasure: number;
  returnMeasure: number | null;
}

/** A metronome drop-out session split into with / without / click-back parts. */
export interface DropoutSplit extends Dropout {
  /** Measures before dropMeasure (including the fade-out). */
  withMetronome: PartStats;
  /** Measures from dropMeasure until returnMeasure (or the end). */
  withoutMetronome: PartStats;
  /** Measures from returnMeasure on; null when the click didn't return. */
  clickBack: PartStats | null;
  /** Drift over the part played without the metronome only. */
  withoutDrift: DriftAnalysis;
}

function partStats(hits: readonly TraceHit[], missed: number): PartStats {
  let perfect = 0;
  let early = 0;
  let late = 0;
  let extra = 0;
  let devSum = 0;
  let scored = 0;
  for (const h of hits) {
    if (h.result === 'extra') extra++;
    else if (h.result === 'early') early++;
    else if (h.result === 'late') late++;
    else perfect++;
    if (isScored(h)) {
      devSum += Math.abs(h.deviationMs);
      scored++;
    }
  }
  const totalExpected = perfect + early + late + missed;
  const pct = (c: number): number => (totalExpected === 0 ? 0 : Math.round((c / totalExpected) * 1000) / 10);
  return {
    totalExpected,
    perfect,
    early,
    late,
    missed,
    extra,
    percent: { perfect: pct(perfect), early: pct(early), late: pct(late), missed: pct(missed) },
    meanAbsDeviationMs: scored === 0 ? 0 : devSum / scored,
  };
}

/** Splits a session's results at the measures where the metronome dropped out and came back. */
export function splitAtDrop(trace: SessionTrace, dropout: Dropout): DropoutSplit {
  const { dropMeasure, returnMeasure } = dropout;
  const zone = (p: NotePos): 0 | 1 | 2 =>
    p.measure < dropMeasure ? 0 : returnMeasure !== null && p.measure >= returnMeasure ? 2 : 1;
  const part = (z: 0 | 1 | 2) => ({
    hits: trace.hits.filter((h) => zone(h) === z),
    missed: trace.missed.filter((m) => zone(m) === z),
  });
  const [withPart, withoutPart, backPart] = [part(0), part(1), part(2)];
  return {
    dropMeasure,
    returnMeasure,
    withMetronome: partStats(withPart.hits, withPart.missed.length),
    withoutMetronome: partStats(withoutPart.hits, withoutPart.missed.length),
    clickBack: returnMeasure === null ? null : partStats(backPart.hits, backPart.missed.length),
    withoutDrift: analyzeDrift({ ...trace, ...withoutPart }),
  };
}

/** Builds the chartable trace of a just-finished session. */
export function traceFromSummary(summary: Summary, config: SessionConfig): SessionTrace {
  return {
    stepsPerMeasure: config.steps.length,
    toleranceMs: config.toleranceMs,
    hits: summary.hits.map((h) => ({
      measure: h.measure,
      step: h.step,
      deviationMs: h.deviationMs,
      result: h.anchor ? 'anchor' : h.result,
      ...(h.velocity === undefined ? {} : { velocity: h.velocity }),
      ...(h.voice ? { voice: h.voice } : {}),
    })),
    missed: summary.missedNotes.map(({ measure, step, voice }) => ({ measure, step, ...(voice ? { voice } : {}) })),
    ...(config.accents?.some(Boolean) ? { accents: [...config.accents] } : {}),
  };
}
