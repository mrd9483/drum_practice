import { describe, expect, it } from 'vitest';
import {
  buildClickPlan,
  clicksInRange,
  planEnd,
  perfToCtxTime,
  returnMeasureFor,
  scheduleStep,
  sampleClockOffset,
  updateClockEstimate,
  type AudioClock,
  type ClockEstimate,
} from './metronome';

describe('metronome scheduling', () => {
  it('converts performance ms to AudioContext seconds via the clock offset', () => {
    expect(perfToCtxTime(1500, 0.5)).toBeCloseTo(2);
  });

  /** Runs 25 ms ticks over 10 s of 500 ms beats with rendering `latencyMs` (± jitter) ahead of what is heard. */
  function simulate(latencyMs: number, jitterMs = 0) {
    const offsetSec = 4; // heard ctx time = perf time + 4 s
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: null, dropMeasure: null });
    const originMs = 10_300; // 300 ms after Arm, like the count-in lead
    let cursor = (10_000 - originMs) / 500;
    const scheduled: { when: number; accent: boolean; at: number }[] = [];
    for (let now = 10_000, i = 0; now <= 20_000; now += 25, i++) {
      // currentTime advances in render quanta, so the apparent latency jitters.
      const ctxTime = perfToCtxTime(now, offsetSec) + (latencyMs + (i % 2) * jitterMs) / 1000;
      const step = scheduleStep({ plan, beatsPerMeasure: 4, originMs, beatMs: 500, cursor, nowMs: now, ctxTime, offsetSec });
      scheduled.push(...step.clicks.map((c) => ({ ...c, at: ctxTime })));
      cursor = step.cursor;
    }
    return { scheduled, offsetSec, originMs };
  }

  it('schedules every click once and on time despite 200 ms output latency', () => {
    const { scheduled, offsetSec, originMs } = simulate(200, 3);
    // Beats heard at 10.3 s … 20.0 s, plus those within the window at the last tick.
    const beats = scheduled.map((c) => Math.round(((c.when - offsetSec) * 1000 - originMs) / 500));
    expect(beats).toEqual(Array.from({ length: beats.length }, (_, b) => b));
    expect(beats.length).toBeGreaterThanOrEqual(20);
    for (const [b, c] of scheduled.entries()) {
      expect(c.when).toBeCloseTo(perfToCtxTime(originMs + b * 500, offsetSec), 9);
      expect(c.when).toBeGreaterThanOrEqual(c.at); // never in the render past
      expect(c.accent).toBe(b % 4 === 0);
    }
  });

  it('drops clicks whose heard time is already behind the rendering position', () => {
    const plan = buildClickPlan({ countInBeats: 0, beatsPerMeasure: 4, metronome: true, lengthMeasures: null, dropMeasure: null });
    // Beat 0 is heard at 1.0 s, but at perf 900 rendering is already 200 ms ahead, at 1.1 s.
    const step = scheduleStep({ plan, beatsPerMeasure: 4, originMs: 1000, beatMs: 200, cursor: -1, nowMs: 900, ctxTime: 1.1, offsetSec: 0 });
    expect(step.clicks.map((c) => c.when)).toEqual([1.2]);
  });
});

describe('click plan', () => {
  it('clicks the count-in only when the metronome is off', () => {
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: false, lengthMeasures: null, dropMeasure: null });
    expect(plan).toEqual([{ fromBeat: 0, toBeat: 4, every: 1 }]);
    expect(planEnd(plan)).toBe(4);
    expect(planEnd(buildClickPlan({ countInBeats: 0, beatsPerMeasure: 4, metronome: false, lengthMeasures: null, dropMeasure: null }))).toBe(0);
  });

  it('clicks forever without a drop-out', () => {
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: null, dropMeasure: null });
    expect(planEnd(plan)).toBe(Infinity);
    expect(clicksInRange(plan, 4, 1000, 1002)).toEqual([
      { beat: 1000, accent: true },
      { beat: 1001, accent: false },
    ]);
  });

  it('thins the clicks over 4 measures before the drop measure, then goes silent', () => {
    // 1 measure count-in, drop at session measure 7: beats 1 & 3 over session measures 3-4, downbeats over 5-6.
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: null, dropMeasure: 7 });
    const perMeasure = Array.from({ length: 16 }, (_, m) => clicksInRange(plan, 4, m * 4, (m + 1) * 4).length);
    expect(perMeasure).toEqual([4, 4, 4, 4, 2, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(planEnd(plan)).toBe(32);
    expect(clicksInRange(plan, 4, 16, 20)).toEqual([
      { beat: 16, accent: true },
      { beat: 18, accent: false },
    ]);
    expect(clicksInRange(plan, 4, 24, 28)).toEqual([{ beat: 24, accent: true }]);
  });

  it('brings the click back for the last 2 measures of a fixed-length session', () => {
    // 10 measures, drop at 5: full, fade over 1-4, silent 5-7, back for 8-9; nothing after the end.
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: 10, dropMeasure: 5 });
    const perMeasure = Array.from({ length: 12 }, (_, m) => clicksInRange(plan, 4, m * 4, (m + 1) * 4).length);
    expect(perMeasure).toEqual([4, 4, 2, 2, 1, 1, 0, 0, 0, 4, 4, 0]);
    expect(planEnd(plan)).toBe(44);
    expect(clicksInRange(plan, 4, 36, 37)).toEqual([{ beat: 36, accent: true }]);
  });

  it('skips the return when the session is too short after the drop', () => {
    expect(returnMeasureFor(10, 5)).toBe(8);
    expect(returnMeasureFor(5, 2)).toBe(3);
    expect(returnMeasureFor(4, 2)).toBeNull();
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: 4, dropMeasure: 2 });
    expect(planEnd(plan)).toBe(12);
  });

  it('fades straight to downbeats in meters without a beats-1-and-3 stage', () => {
    const plan = buildClickPlan({ countInBeats: 3, beatsPerMeasure: 3, metronome: true, lengthMeasures: null, dropMeasure: 5 });
    const perMeasure = Array.from({ length: 8 }, (_, m) => clicksInRange(plan, 3, m * 3, (m + 1) * 3).length);
    expect(perMeasure).toEqual([3, 3, 1, 1, 1, 1, 0, 0]);
  });

  it('stops clicking at the end of a fixed-length session', () => {
    const plan = buildClickPlan({ countInBeats: 4, beatsPerMeasure: 4, metronome: true, lengthMeasures: 3, dropMeasure: null });
    expect(planEnd(plan)).toBe(16);
    expect(clicksInRange(plan, 4, 12, 100).map((c) => c.beat)).toEqual([12, 13, 14, 15]);
  });

  it('shortens the fade when the drop comes early, never touching the count-in', () => {
    const plan = buildClickPlan({ countInBeats: 8, beatsPerMeasure: 4, metronome: true, lengthMeasures: null, dropMeasure: 2 });
    expect(plan).toEqual([
      { fromBeat: 0, toBeat: 8, every: 1 },
      { fromBeat: 8, toBeat: 16, every: 4 },
    ]);
  });

  it('yields every click exactly once across arbitrary consecutive ranges', () => {
    const plan = buildClickPlan({ countInBeats: 3, beatsPerMeasure: 3, metronome: true, lengthMeasures: null, dropMeasure: 5 });
    const all = clicksInRange(plan, 3, 0, 100);
    const pieces: number[] = [];
    let from = 0;
    for (let to = 0.37; from < 100; to = Math.min(100, to + 0.37)) {
      pieces.push(...clicksInRange(plan, 3, from, to).map((c) => c.beat));
      from = to;
    }
    expect(pieces).toEqual(all.map((c) => c.beat));
    // Count-in 3, one full measure 3, then downbeats only over 4 measures.
    expect(all).toHaveLength(3 + 3 + 4);
  });
});

const clock = (c: Partial<AudioClock>): AudioClock => ({
  state: 'running',
  currentTime: 3,
  baseLatency: 0.005,
  outputLatency: 0.02,
  getOutputTimestamp: () => ({ contextTime: 0, performanceTime: 0 }),
  ...c,
});

describe('clock offset sampling', () => {
  it('uses the output timestamp when it is valid', () => {
    const ctx = clock({ getOutputTimestamp: () => ({ contextTime: 2.9, performanceTime: 10_400 }) });
    expect(sampleClockOffset(ctx, 10_450)).toBeCloseTo(2.9 - 10.4, 9);
  });

  it('falls back to currentTime minus latency while the timestamp is not valid yet', () => {
    expect(sampleClockOffset(clock({}), 10_000)).toBeCloseTo(3 - 0.025 - 10, 9);
    expect(sampleClockOffset(clock({ getOutputTimestamp: undefined }), 10_000)).toBeCloseTo(3 - 0.025 - 10, 9);
  });

  it('never anchors to a suspended or not yet rendering context', () => {
    // A suspended context's clock is frozen: anchoring "now" to it would put every click late.
    expect(sampleClockOffset(clock({ state: 'suspended' }), 10_000)).toBeNull();
    const stale = () => ({ contextTime: 2.9, performanceTime: 9_000 });
    expect(sampleClockOffset(clock({ state: 'suspended', getOutputTimestamp: stale }), 10_000)).toBeNull();
    expect(sampleClockOffset(clock({ currentTime: 0 }), 10_000)).toBeNull();
  });
});

function fold(samples: Array<number | null>, from: ClockEstimate | null = null): ClockEstimate | null {
  return samples.reduce<ClockEstimate | null>(updateClockEstimate, from);
}

/** Deterministic ±`amp` s jitter around `offset`. */
function jittery(offset: number, amp: number, n: number, seed = 1): number[] {
  let s = seed;
  return Array.from({ length: n }, () => {
    s = (s * 16807) % 2147483647;
    return offset + ((s / 2147483647) * 2 - 1) * amp;
  });
}

describe('clock offset estimate', () => {
  it('drops the estimate when the clock stops running', () => {
    expect(fold([null])).toBeNull();
    expect(fold([5, 5, null])).toBeNull();
    expect(fold([null, 5])?.offsetSec).toBe(5);
  });

  it('smooths jittery samples so click placement stays put', () => {
    const offset = -7.25;
    const est = fold(jittery(offset, 0.002, 40));
    expect(Math.abs((est?.offsetSec ?? 0) - offset)).toBeLessThan(0.0005);
    // Once settled, a further jittery sample moves the clicks by well under a millisecond.
    let prev = est;
    for (const sample of jittery(offset, 0.002, 40, 7)) {
      const next = updateClockEstimate(prev, sample);
      expect(Math.abs((next?.offsetSec ?? 0) - (prev?.offsetSec ?? 0))).toBeLessThan(0.0002);
      prev = next;
    }
  });

  it('converges quickly from a fresh start', () => {
    // The first few ticks before the first count-in click must already average out jitter.
    const est = fold(jittery(1, 0.002, 7, 3));
    expect(Math.abs((est?.offsetSec ?? 0) - 1)).toBeLessThan(0.0012);
  });

  it('ignores a lone outlier sample', () => {
    const settled = fold(jittery(1, 0.001, 30));
    const est = fold([1.08, ...jittery(1, 0.001, 3, 5)], settled);
    expect(Math.abs((est?.offsetSec ?? 0) - 1)).toBeLessThan(0.0005);
  });

  it('jumps to a confirmed large step in the offset', () => {
    const settled = fold(jittery(1, 0.001, 30));
    const est = fold(jittery(1.05, 0.001, 3, 9), settled);
    expect(Math.abs((est?.offsetSec ?? 0) - 1.05)).toBeLessThan(0.0015);
  });

  it('tracks a small step in the offset (drift, latency change)', () => {
    const settled = fold(jittery(1, 0.001, 30));
    // 25 ms ticks: 2 s after a 6 ms step the estimate has followed it.
    const est = fold(jittery(1.006, 0.001, 80, 11), settled);
    expect(Math.abs((est?.offsetSec ?? 0) - 1.006)).toBeLessThan(0.0005);
  });
});
