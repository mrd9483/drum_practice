import { DEFAULT_VOICE, playVoice, type VoiceId } from './sounds';

/** The parts of an AudioContext the click clock reads (an AudioContext satisfies it). */
export interface AudioClock {
  readonly state: AudioContextState;
  readonly currentTime: number;
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  getOutputTimestamp?(): AudioTimestamp;
}

/**
 * AudioContext time (s) heard at performance.now() = `perfMs`, given the clock offset
 * (audio clock minus performance clock, in seconds).
 */
export function perfToCtxTime(perfMs: number, offsetSec: number): number {
  return perfMs / 1000 + offsetSec;
}

/** Clock offset from getOutputTimestamp(), or null while it isn't valid (e.g. right after resume). */
function outputTimestampOffset(ctx: AudioClock): number | null {
  const ts = ctx.getOutputTimestamp?.();
  const ctxTime = ts?.contextTime ?? 0;
  const perfTime = ts?.performanceTime ?? 0;
  return ctxTime > 0 && perfTime > 0 ? ctxTime - perfTime / 1000 : null;
}

/**
 * One raw clock-offset sample taken at performance time `nowMs`: from the output timestamp
 * when valid (it ties the sample being heard to the performance clock, so clicks land
 * audibly on the grid), else currentTime minus the reported latency. Null unless the clock
 * runs: a suspended or not yet rendering context's frozen time must never anchor clicks.
 */
export function sampleClockOffset(ctx: AudioClock, nowMs: number): number | null {
  if (ctx.state !== 'running' || ctx.currentTime <= 0) return null;
  const fromOutput = outputTimestampOffset(ctx);
  if (fromOutput !== null) return fromOutput;
  const latency = (ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0);
  return ctx.currentTime - latency - nowMs / 1000;
}

/** Smoothed clock offset, refreshed from a raw sample every scheduler tick. */
export interface ClockEstimate {
  offsetSec: number;
  /** Samples averaged so far, capped at SMOOTHING_SAMPLES (from then on an EMA). */
  samples: number;
  /** Consecutive samples further than STEP_SEC from the estimate. */
  outliers: number;
}

/** Averaging window: 20 ticks of 25 ms, so jitter is averaged over about half a second. */
const SMOOTHING_SAMPLES = 20;
/** Disagreement beyond which a sample is not jitter but an outlier or a clock step. */
const STEP_SEC = 0.02;
/** Consecutive outliers that confirm a clock step. */
const STEP_CONFIRM_SAMPLES = 3;

/**
 * Folds one raw sample into the estimate: a running mean of the first samples, then an
 * EMA, so timestamp jitter doesn't move the clicks while slow drift is followed. A lone
 * outlier is ignored; a persistent one is a clock step and restarts the estimate from it.
 * A null sample (clock not running) drops the estimate: the offset changes when it resumes.
 */
export function updateClockEstimate(prev: ClockEstimate | null, sample: number | null): ClockEstimate | null {
  if (sample === null) return null;
  if (prev === null) return { offsetSec: sample, samples: 1, outliers: 0 };
  const error = sample - prev.offsetSec;
  if (Math.abs(error) > STEP_SEC) {
    return prev.outliers + 1 < STEP_CONFIRM_SAMPLES
      ? { ...prev, outliers: prev.outliers + 1 }
      : { offsetSec: sample, samples: 1, outliers: 0 };
  }
  const samples = Math.min(prev.samples + 1, SMOOTHING_SAMPLES);
  return { offsetSec: prev.offsetSec + error / samples, samples, outliers: 0 };
}

/**
 * A run of clicks over whole beats [fromBeat, toBeat) of the click grid: a beat clicks when its
 * position in the measure is a multiple of `every` (1 = every beat, beatsPerMeasure = downbeats only).
 */
export interface ClickSegment {
  fromBeat: number;
  toBeat: number;
  every: number;
}

/** Ascending, non-overlapping segments; beats outside every segment are silent. */
export type ClickPlan = readonly ClickSegment[];

/** One click at a beat of the click grid. */
export interface PlannedClick {
  beat: number;
  accent: boolean;
}

/** Measures over which the clicks thin out before the metronome drops out. */
export const FADE_MEASURES = 4;
/** Measures at the end of a drop-out session in which the click returns, so drift can be heard. */
export const RETURN_MEASURES = 2;

/** Session measure from which the click returns; null when the session is too short for it after the drop. */
export function returnMeasureFor(lengthMeasures: number, dropMeasure: number): number | null {
  const back = lengthMeasures - RETURN_MEASURES;
  return back > dropMeasure ? back : null;
}

export interface ClickPlanOptions {
  /** Count-in beats at the start of the grid; they always click. */
  countInBeats: number;
  beatsPerMeasure: number;
  /** Whether the metronome clicks after the count-in. */
  metronome: boolean;
  /** Fixed session length in measures: no clicks past its end. Null = endless. */
  lengthMeasures: number | null;
  /**
   * Session measure (0 = first measure after the count-in) from which the clicks stop. The
   * FADE_MEASURES before it (never the count-in) thin out; with a fixed length the click
   * returns for the last RETURN_MEASURES. Null = never.
   */
  dropMeasure: number | null;
}

/** The click track of a session: count-in, then steady clicks, optionally fading out and returning at the end. */
export function buildClickPlan(o: ClickPlanOptions): ClickSegment[] {
  const segments: ClickSegment[] = [{ fromBeat: 0, toBeat: o.countInBeats, every: 1 }];
  const beatOf = (measure: number): number => o.countInBeats + Math.max(0, measure) * o.beatsPerMeasure;
  if (o.metronome) {
    const end = o.lengthMeasures === null ? Infinity : beatOf(o.lengthMeasures);
    if (o.dropMeasure === null) {
      segments.push({ fromBeat: o.countInBeats, toBeat: end, every: 1 });
    } else {
      // Thinning stages (`every` values): beats 1 and 3, then downbeats only, in even meters of 4+;
      // otherwise downbeats only.
      const beats = o.beatsPerMeasure;
      const stages = beats >= 4 && beats % 2 === 0 ? [2, beats] : [beats];
      const perStage = FADE_MEASURES / stages.length;
      const fadeFrom = o.dropMeasure - FADE_MEASURES;
      segments.push({ fromBeat: o.countInBeats, toBeat: beatOf(fadeFrom), every: 1 });
      stages.forEach((every, i) =>
        segments.push({ fromBeat: beatOf(fadeFrom + i * perStage), toBeat: beatOf(fadeFrom + (i + 1) * perStage), every }),
      );
      const back = o.lengthMeasures === null ? null : returnMeasureFor(o.lengthMeasures, o.dropMeasure);
      if (back !== null) segments.push({ fromBeat: beatOf(back), toBeat: end, every: 1 });
    }
  }
  return segments.filter((s) => s.toBeat > s.fromBeat);
}

/** Beat at which the plan's last click segment ends (Infinity for an endless click track). */
export const planEnd = (plan: ClickPlan): number => (plan.length === 0 ? 0 : plan[plan.length - 1].toBeat);

/**
 * Clicks of the plan at beat positions in [fromBeat, toBeat), ascending. Consecutive
 * half-open ranges yield every click exactly once. Accents fall on measure downbeats.
 */
export function clicksInRange(plan: ClickPlan, beatsPerMeasure: number, fromBeat: number, toBeat: number): PlannedClick[] {
  const out: PlannedClick[] = [];
  for (const seg of plan) {
    const hi = Math.min(seg.toBeat, toBeat);
    for (let beat = Math.max(seg.fromBeat, Math.ceil(fromBeat)); beat < hi; beat++) {
      const inMeasure = beat % beatsPerMeasure;
      if (inMeasure % seg.every === 0) out.push({ beat, accent: inMeasure === 0 });
    }
  }
  return out;
}

const LOOKAHEAD_MS = 120;
const TICK_MS = 25;
/** How long session Start / calibration Start wait for audio before carrying on without clicks. */
const AUDIO_START_TIMEOUT_MS = 3000;
/** How long a running clock may take to report a valid output timestamp. */
const OUTPUT_TIMESTAMP_WAIT_MS = 500;
const AUDIO_POLL_MS = 10;

/** A click to schedule at AudioContext time `when` (s). */
export interface ScheduledClick {
  when: number;
  accent: boolean;
}

export interface ScheduleStep {
  plan: ClickPlan;
  beatsPerMeasure: number;
  /** Beat grid: beat b is heard at perf time originMs + b * beatMs. */
  originMs: number;
  beatMs: number;
  /** Beat position up to which clicks were already considered. */
  cursor: number;
  nowMs: number;
  /** AudioContext currentTime (s): where rendering is now. */
  ctxTime: number;
  /** Clock offset (heard ctx time minus perf time, s). */
  offsetSec: number;
}

/**
 * One scheduler tick: the clicks to schedule and the advanced cursor. The window is decided in
 * the render domain: rendering (currentTime) runs ahead of what is heard by the output latency,
 * so the window reaches LOOKAHEAD_MS past currentTime, i.e. the latency plus LOOKAHEAD_MS past
 * the heard now. A click whose heard time is already behind currentTime is dropped, never late.
 */
export function scheduleStep(s: ScheduleStep): { clicks: ScheduledClick[]; cursor: number } {
  const latencyMs = Math.max(0, (s.ctxTime - perfToCtxTime(s.nowMs, s.offsetSec)) * 1000);
  // Never backwards: currentTime moves in render quanta, so the measured latency jitters.
  const until = Math.max(s.cursor, (s.nowMs + latencyMs + LOOKAHEAD_MS - s.originMs) / s.beatMs);
  const clicks: ScheduledClick[] = [];
  for (const c of clicksInRange(s.plan, s.beatsPerMeasure, s.cursor, until)) {
    const when = perfToCtxTime(s.originMs + c.beat * s.beatMs, s.offsetSec);
    if (when >= s.ctxTime) clicks.push({ when, accent: c.accent });
  }
  return { clicks, cursor: until };
}

/** WebAudio click track locked to a performance.now() beat grid. */
export class Metronome {
  /** Voice used for every subsequently scheduled click. */
  voice: VoiceId = DEFAULT_VOICE;
  private timer: number | undefined;
  private readonly nodes = new Set<AudioScheduledSourceNode>();

  constructor(private readonly ctx: AudioContext) {}

  /**
   * Resumes audio — call synchronously inside a user gesture — and resolves true once the
   * clock runs and reports its output timestamp (where supported), so a grid fixed after it
   * gets the same click alignment on the first start as on later ones. False if audio
   * doesn't start in time.
   */
  async resume(): Promise<boolean> {
    let failed = false;
    this.ctx.resume().catch(() => {
      failed = true;
    });
    const begin = performance.now();
    let runningSince: number | null = null;
    for (;;) {
      const now = performance.now();
      if (sampleClockOffset(this.ctx, now) === null) runningSince = null;
      else {
        runningSince ??= now;
        const timestamped = typeof this.ctx.getOutputTimestamp !== 'function' || outputTimestampOffset(this.ctx) !== null;
        if (timestamped || now - runningSince >= OUTPUT_TIMESTAMP_WAIT_MS) return true;
      }
      if (failed || now - begin >= AUDIO_START_TIMEOUT_MS) return false;
      await new Promise((resolve) => setTimeout(resolve, AUDIO_POLL_MS));
    }
  }

  /**
   * Plays `plan` on the beat grid with beat b at originMs + b * beatMs (clicks already past
   * are skipped). Restarting replaces the previous plan. Clicks wait while the audio clock
   * isn't running and start on the grid once it is.
   */
  start(originMs: number, beatMs: number, beatsPerMeasure: number, plan: ClickPlan): void {
    this.stop();
    // A fresh estimate per start: every start anchors the same way.
    let clock: ClockEstimate | null = null;
    const end = planEnd(plan);
    /** Beat position up to which clicks have been scheduled. */
    let cursor = (performance.now() - originMs) / beatMs;
    const tick = (): void => {
      const now = performance.now();
      clock = updateClockEstimate(clock, sampleClockOffset(this.ctx, now));
      if (!clock) return;
      const step = scheduleStep({
        plan,
        beatsPerMeasure,
        originMs,
        beatMs,
        cursor,
        nowMs: now,
        ctxTime: this.ctx.currentTime,
        offsetSec: clock.offsetSec,
      });
      for (const c of step.clicks) this.click(c.when, c.accent);
      cursor = step.cursor;
      if (cursor >= end) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
    this.timer = setInterval(tick, TICK_MS);
    tick();
  }

  /** Plays one (accented) sound right away, e.g. to preview the voice. */
  preview(): void {
    this.click(this.ctx.currentTime + 0.01, true);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const n of this.nodes) n.stop();
    this.nodes.clear();
  }

  private click(when: number, accent: boolean): void {
    for (const node of playVoice(this.ctx, this.voice, when, accent)) {
      this.nodes.add(node);
      node.onended = () => this.nodes.delete(node);
    }
  }
}
