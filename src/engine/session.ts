import type { HitEvent, HitResult, SessionConfig, Summary } from './types';

/** Returns null when the config is valid, otherwise a human-readable reason. */
export function validateConfig(c: SessionConfig): string | null {
  if (!Number.isFinite(c.bpm) || c.bpm <= 0) return 'BPM must be a positive number.';
  if (!Number.isInteger(c.beatsPerMeasure) || c.beatsPerMeasure < 1) return 'Beats per measure must be a positive integer.';
  if (!Number.isInteger(c.subdivision) || c.subdivision < 1 || c.subdivision > 12) {
    return 'Subdivision must be a whole number of steps per beat from 1 to 12.';
  }
  const expectedLen = c.beatsPerMeasure * c.subdivision;
  if (!Array.isArray(c.steps) || c.steps.length !== expectedLen) {
    return `Pattern must have exactly ${expectedLen} steps (beats per measure × subdivision).`;
  }
  if (c.hihatSteps !== undefined && c.hihatSteps.length !== expectedLen) return 'The hi-hat line must match the pattern’s steps.';
  if (c.kickSteps !== undefined && c.kickSteps.length !== expectedLen) return 'The kick line must match the pattern’s steps.';
  if (![c.steps, c.hihatSteps, c.kickSteps].some((line) => line?.some(Boolean))) return 'Pattern must have at least one note.';
  if (c.accents !== undefined && c.accents.length !== expectedLen) return 'Accents must match the pattern’s steps.';
  if (!Number.isFinite(c.toleranceMs) || c.toleranceMs < 0) {
    return 'Tolerance must be a non-negative number of milliseconds.';
  }
  if (!Number.isInteger(c.silenceMeasures) || c.silenceMeasures < 1) return 'Silence measures must be a positive integer.';
  if (c.lengthMeasures !== undefined && (!Number.isInteger(c.lengthMeasures) || c.lengthMeasures < 1)) {
    return 'Session length must be a positive whole number of measures.';
  }
  return null;
}

/**
 * Pure timing/scoring state for one line of notes (see KitSession for hands + kick). All
 * times are caller-supplied milliseconds on a single clock (performance.now / MIDI timestamps).
 *
 * Expected notes are addressed by a global index k: measure = floor(k / n),
 * step = active[k % n], where n is the number of active steps per measure.
 */
export class TimingSession {
  readonly stepMs: number;
  readonly measureMs: number;

  private readonly toleranceMs: number;
  private readonly silenceMs: number;
  /** Indices of active steps within a measure, ascending. */
  private readonly active: number[];
  /** Fixed-length mode: number of expected notes (indices [0, lengthNotes)); null otherwise. */
  private readonly lengthNotes: number | null;

  private origin: number | null = null;
  private lastHitTime = -Infinity;
  private readonly claimed = new Set<number>();
  private readonly hits: HitEvent[] = [];
  /** Highest k claimed by a non-extra hit. */
  private lastClaimed = -1;

  /** Notes with index < missCursor have had their match window close and are in scope. */
  private missCursor = 0;
  private liveMissed = 0;

  constructor(config: SessionConfig) {
    const err = validateConfig(config);
    if (err) throw new Error(`Invalid session config: ${err}`);
    if (!config.steps.some(Boolean)) throw new Error('Invalid session config: a line needs at least one note.');
    this.stepMs = 60000 / config.bpm / config.subdivision;
    this.measureMs = this.stepMs * config.steps.length;
    this.toleranceMs = config.toleranceMs;
    this.silenceMs = config.silenceMeasures * this.measureMs;
    this.active = [];
    config.steps.forEach((on, i) => {
      if (on) this.active.push(i);
    });
    this.lengthNotes = config.lengthMeasures === undefined ? null : config.lengthMeasures * this.active.length;
  }

  get started(): boolean {
    return this.origin !== null;
  }

  get gridOrigin(): number | null {
    return this.origin;
  }

  /** Measures up to and including the latest claimed note (0 before any): how far play has reached. */
  get measuresReached(): number {
    return this.lastClaimed < 0 ? 0 : Math.floor(this.lastClaimed / this.active.length) + 1;
  }

  /**
   * Fixed-length mode only: the end of the last expected note's match window (half the gap
   * to the next note). Null before the origin is known or without a fixed length.
   */
  get endTime(): number | null {
    if (this.origin === null || this.lengthNotes === null) return null;
    const last = this.noteTime(this.lengthNotes - 1);
    return last + (this.noteTime(this.lengthNotes) - last) / 2;
  }

  /**
   * Starts an explicit-origin session: measure 0 begins at `originMs` (e.g. right after
   * a count-in). Every hit is then scored normally, including the first.
   */
  start(originMs: number): void {
    if (this.origin !== null) throw new Error('Session already started.');
    this.origin = originMs;
  }

  /**
   * Scores a hit. Returns null for a hit too early to belong to note 0 (before its
   * match window, e.g. a stray hit during the count-in), or in fixed-length mode one
   * past the last note's match window; such hits are ignored. `velocity` (MIDI only) is
   * carried onto the hit event unchanged.
   */
  hit(timeMs: number, velocity?: number): HitEvent | null {
    const vel = velocity === undefined ? {} : { velocity };
    if (this.origin === null) {
      this.origin = timeMs - this.active[0] * this.stepMs;
      this.lastHitTime = timeMs;
      return this.record(0, {
        time: timeMs,
        result: 'perfect',
        deviationMs: 0,
        measure: 0,
        step: this.active[0],
        anchor: true,
        ...vel,
      });
    }

    if (timeMs < this.noteTime(0) - (this.noteTime(0) - this.noteTime(-1)) / 2) return null;
    const k = this.nearestIndex(timeMs);
    if (this.lengthNotes !== null && k >= this.lengthNotes) return null;
    if (timeMs > this.lastHitTime) this.lastHitTime = timeMs;

    const deviationMs = timeMs - this.noteTime(k);
    const n = this.active.length;
    const pos = { measure: Math.floor(k / n), step: this.active[k % n] };

    if (this.claimed.has(k)) {
      const ev: HitEvent = { time: timeMs, result: 'extra', deviationMs, ...pos, ...vel };
      this.hits.push(ev);
      return ev;
    }

    const tol = this.toleranceMs;
    const result: HitResult = deviationMs < -tol ? 'early' : deviationMs > tol ? 'late' : 'perfect';
    // A late-arriving timestamp may claim a note already counted as a live miss.
    if (k < this.missCursor) this.liveMissed--;
    return this.record(k, { time: timeMs, result, deviationMs, ...pos, ...vel });
  }

  /**
   * Live miss count, scoped like summary(): only notes in measures up to that of the
   * latest claimed note. The cursor stops at that scope's end and resumes once a later
   * hit extends it, so out-of-scope notes are counted only if play resumes. In
   * fixed-length mode the scope is the whole length, so skipped notes count as time passes.
   * `scopeMeasures`: play reached this far on another line, so this line's notes there count too.
   */
  missedSoFar(nowMs: number, scopeMeasures = 0): number {
    if (this.origin === null) return 0;
    const n = this.active.length;
    const scopeEnd = this.lengthNotes ?? Math.max(this.measuresReached, scopeMeasures) * n;
    let k = this.missCursor;
    while (k < scopeEnd) {
      const t = this.noteTime(k);
      const window = (this.noteTime(k + 1) - t) / 2;
      if (!(t + window < nowMs)) break;
      if (!this.claimed.has(k)) this.liveMissed++;
      k++;
    }
    this.missCursor = k;
    return this.liveMissed;
  }

  /** Fixed-length: once now is past endTime. Otherwise: after silenceMeasures without a hit. */
  isFinished(nowMs: number): boolean {
    if (this.origin === null) return false;
    const end = this.endTime;
    if (end !== null) return nowMs > end;
    return nowMs - Math.max(this.lastHitTime, this.origin) >= this.silenceMs;
  }

  /** `measures`: count this many measures (silence mode), e.g. how far play reached on any line. */
  summary(measures?: number): Summary {
    let perfect = 0;
    let early = 0;
    let late = 0;
    let extra = 0;
    let devSum = 0;
    let devCount = 0;
    for (const h of this.hits) {
      switch (h.result) {
        case 'perfect':
          perfect++;
          break;
        case 'early':
          early++;
          break;
        case 'late':
          late++;
          break;
        case 'extra':
          extra++;
          continue;
      }
      if (!h.anchor) {
        devSum += Math.abs(h.deviationMs);
        devCount++;
      }
    }

    const n = this.active.length;
    // Fixed length counts the whole length once the grid exists (never-started sessions are empty).
    const measuresPlayed =
      this.lengthNotes !== null
        ? this.origin === null
          ? 0
          : this.lengthNotes / n
        : Math.max(this.measuresReached, measures ?? 0);
    const totalExpected = measuresPlayed * n;
    // Every claimed note lies within the counted measures, so the rest are misses.
    const missed = totalExpected - (perfect + early + late);
    const pct = (c: number): number => (totalExpected === 0 ? 0 : Math.round((c / totalExpected) * 1000) / 10);
    const missedNotes: Summary['missedNotes'] = [];
    for (let k = 0; k < totalExpected; k++) {
      if (!this.claimed.has(k)) missedNotes.push({ measure: Math.floor(k / n), step: this.active[k % n] });
    }

    return {
      totalExpected,
      perfect,
      early,
      late,
      missed,
      extra,
      percent: { perfect: pct(perfect), early: pct(early), late: pct(late), missed: pct(missed) },
      measuresPlayed,
      meanAbsDeviationMs: devCount === 0 ? 0 : devSum / devCount,
      hits: this.hits.slice(),
      missedNotes,
    };
  }

  private record(k: number, ev: HitEvent): HitEvent {
    this.claimed.add(k);
    if (k > this.lastClaimed) this.lastClaimed = k;
    this.hits.push(ev);
    return ev;
  }

  /** Time of note k; k may be negative (notes of measures before the origin). */
  private noteTime(k: number): number {
    const n = this.active.length;
    const measure = Math.floor(k / n);
    return (this.origin as number) + measure * this.measureMs + this.active[k - measure * n] * this.stepMs;
  }

  /** Index of the expected note nearest to t (ties go to the earlier note); never negative. */
  private nearestIndex(t: number): number {
    const n = this.active.length;
    const m = Math.floor((t - (this.origin as number)) / this.measureMs);
    let best = 0;
    let bestDist = Infinity;
    // Candidates: the last note of the previous measure through the first note of the next.
    const lo = Math.max(0, (m - 1) * n + n - 1);
    const hi = Math.max(0, (m + 1) * n);
    for (let k = lo; k <= hi; k++) {
      const d = Math.abs(t - this.noteTime(k));
      if (d < bestDist) {
        bestDist = d;
        best = k;
      }
    }
    return best;
  }
}
