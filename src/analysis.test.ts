import { describe, expect, it } from 'vitest';
import {
  analyzeDrift,
  analyzeIntensity,
  analyzeKitIntensity,
  perMeasureMeans,
  regressionSlope,
  rollingAverage,
  splitAtDrop,
  type SessionTrace,
  type TraceHit,
} from './analysis';

/** Quarter notes in 4/4 (4 steps per measure), one hit per note with the given deviations. */
function trace(devs: number[], toleranceMs = 30, extra: TraceHit[] = []): SessionTrace {
  const hits: TraceHit[] = devs.map((d, i) => ({
    measure: Math.floor(i / 4),
    step: i % 4,
    deviationMs: d,
    result: d < -toleranceMs ? 'early' : d > toleranceMs ? 'late' : 'perfect',
  }));
  return { stepsPerMeasure: 4, toleranceMs, hits: [...hits, ...extra], missed: [] };
}

describe('analyzeIntensity', () => {
  const withVelocities = (vs: number[], extra: TraceHit[] = []): SessionTrace => {
    const t = trace(vs.map(() => 0), 30, extra);
    vs.forEach((v, i) => (t.hits[i].velocity = v));
    return t;
  };

  it('is null for sessions without intensity (keyboard/TAP)', () => {
    expect(analyzeIntensity(trace([0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });

  it('scores identical velocities 100% even and a ±10% spread 90%', () => {
    expect(analyzeIntensity(withVelocities(Array(12).fill(90)))).toMatchObject({ evennessPct: 100, verdict: 'steady' });
    const a = analyzeIntensity(withVelocities(Array.from({ length: 12 }, (_, i) => (i % 2 ? 110 : 90))));
    expect(a?.evennessPct).toBeCloseTo(90);
    expect(a?.verdict).toBe('steady');
  });

  it('detects fading and building toward the end', () => {
    expect(analyzeIntensity(withVelocities([100, 100, 100, 100, 95, 95, 90, 90, 80, 80, 80, 80]))?.verdict).toBe('fading');
    expect(analyzeIntensity(withVelocities([60, 60, 60, 60, 70, 70, 75, 75, 80, 80, 80, 80]))?.verdict).toBe('building');
  });

  it('leaves extras (flams, doubles) out of evenness', () => {
    const flam: TraceHit = { measure: 0, step: 0, deviationMs: 12, result: 'extra', velocity: 20 };
    expect(analyzeIntensity(withVelocities(Array(12).fill(90), [flam]))).toMatchObject({ evennessPct: 100, hits: 12 });
  });

  it('judges accents and other notes each against their own average', () => {
    // Accent on every beat at 120, the 8th after it at 80: perfectly even within each group.
    const vs = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? 120 : 80));
    const accented = withVelocities(vs);
    expect(analyzeIntensity(accented)?.evennessPct).toBeLessThan(85);
    accented.accents = [true, false, true, false];
    expect(analyzeIntensity(accented)).toMatchObject({
      evennessPct: 100,
      verdict: 'steady',
      accents: { hits: 6, mean: 120 },
      others: { hits: 6, mean: 80 },
    });
  });

  it('finds fading even when accents stay strong', () => {
    // Accents hold at 120 while the other notes fade from 95 to 65.
    const vs = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? 120 : 95 - (30 * i) / 11));
    const t = withVelocities(vs);
    t.accents = [true, false, true, false];
    expect(analyzeIntensity(t)).toMatchObject({ verdict: 'fading', verdictGroup: 'others' });
  });

  it('scores each drum against its own level, accents on the snare only', () => {
    // Snare at 100, hi-hat at 60, kick at 110 fading to 80: steady hands, a fading kick.
    const t = withVelocities(Array(12).fill(100));
    t.accents = [true, false, false, false];
    const at = (voice: 'hihat' | 'kick', vs: number[]): TraceHit[] =>
      vs.map((velocity, i) => ({ measure: Math.floor(i / 4), step: i % 4, deviationMs: 0, result: 'perfect', voice, velocity }));
    t.hits.push(...at('hihat', Array(12).fill(60)), ...at('kick', [110, 110, 110, 110, 100, 100, 90, 90, 80, 80, 80, 80]));
    const kit = analyzeKitIntensity(t);
    expect(Object.keys(kit)).toEqual(['hihat', 'snare', 'kick']);
    expect(kit.hihat).toMatchObject({ evennessPct: 100, verdict: 'steady', accents: null, others: { mean: 60 } });
    // Snare accents at 100 match the other snare notes, so the accent group is even too.
    expect(kit.snare).toMatchObject({ evennessPct: 100, accents: { hits: 3 } });
    expect(kit.kick).toMatchObject({ verdict: 'fading', accents: null });
    expect(analyzeKitIntensity(trace([0, 0, 0, 0]))).toEqual({});
  });

  it('withholds a verdict below the minimum hit count', () => {
    expect(analyzeIntensity(withVelocities([90, 90, 90]))).toMatchObject({ verdict: 'insufficient', evennessPct: null, hits: 3 });
  });
});

describe('regressionSlope', () => {
  it('fits a straight line', () => {
    expect(regressionSlope([0, 1, 2, 3], [5, 7, 9, 11])).toBeCloseTo(2);
    expect(regressionSlope([0, 1, 2, 3], [3, 1, 3, 1])).toBeCloseTo(-0.4);
  });

  it('is 0 when all positions coincide', () => {
    expect(regressionSlope([2, 2, 2], [1, 5, 9])).toBe(0);
  });
});

describe('rollingAverage', () => {
  it('averages a trailing window, using fewer values at the start', () => {
    expect(rollingAverage([2, 4, 6, 8, 10], 3)).toEqual([2, 3, 4, 6, 8]);
  });
});

describe('perMeasureMeans', () => {
  it('averages scored hits per measure, ignoring extras and the anchor', () => {
    const hits: TraceHit[] = [
      { measure: 1, step: 0, deviationMs: 10, result: 'perfect' },
      { measure: 0, step: 0, deviationMs: 0, result: 'anchor' },
      { measure: 0, step: 2, deviationMs: -40, result: 'early' },
      { measure: 1, step: 2, deviationMs: 50, result: 'late' },
      { measure: 1, step: 3, deviationMs: 300, result: 'extra' },
    ];
    expect(perMeasureMeans(hits)).toEqual([
      { measure: 0, meanMs: -40, count: 1 },
      { measure: 1, meanMs: 30, count: 2 },
    ]);
  });
});

describe('splitAtDrop', () => {
  it('splits counts, percentages and mean deviation at the drop measure', () => {
    // Measures 0-1 with the metronome, 2-3 without; 4 notes per measure.
    const t = trace([0, 10, -40, 20, 10, -10, 50, 0, 20, 30]);
    t.hits[0].result = 'anchor';
    t.hits.push({ measure: 1, step: 0, deviationMs: 15, result: 'extra' });
    t.missed = [
      { measure: 2, step: 2 },
      { measure: 2, step: 3 },
      { measure: 3, step: 0 },
      { measure: 3, step: 1 },
      { measure: 3, step: 2 },
      { measure: 3, step: 3 },
    ];
    const s = splitAtDrop(t, { dropMeasure: 2, returnMeasure: null });
    expect(s.dropMeasure).toBe(2);
    expect(s.clickBack).toBeNull();
    expect(s.withMetronome).toEqual({
      totalExpected: 8,
      perfect: 6,
      early: 1,
      late: 1,
      missed: 0,
      extra: 1,
      percent: { perfect: 75, early: 12.5, late: 12.5, missed: 0 },
      // Anchor excluded: (10 + 40 + 20 + 10 + 10 + 50 + 0) / 7.
      meanAbsDeviationMs: 140 / 7,
    });
    expect(s.withoutMetronome).toEqual({
      totalExpected: 8,
      perfect: 2,
      early: 0,
      late: 0,
      missed: 6,
      extra: 0,
      percent: { perfect: 25, early: 0, late: 0, missed: 75 },
      meanAbsDeviationMs: 25,
    });
    expect(s.withoutDrift.verdict).toBe('insufficient');
  });

  it('judges drift on the part without the metronome only', () => {
    // Steady with the metronome (2 measures), dragging steadily without it.
    const t = trace([0, 0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 30, 40, 50, 60, 70]);
    expect(splitAtDrop(t, { dropMeasure: 2, returnMeasure: null }).withoutDrift).toMatchObject({
      verdict: 'dragging',
      scoredHits: 8,
    });
  });

  it('separates the measures where the click came back from the part without it', () => {
    // Measures 0-1 with, 2-3 without (dragging), 4 click back (pulled back on time).
    const t = trace([0, 0, 0, 0, 0, 0, 0, 0, 10, 20, 30, 40, 50, 60, 70, 80, 0, 0, 0]);
    t.missed = [{ measure: 4, step: 3 }];
    const s = splitAtDrop(t, { dropMeasure: 2, returnMeasure: 4 });
    expect(s.withoutMetronome).toMatchObject({ totalExpected: 8, perfect: 3, late: 5, missed: 0 });
    expect(s.clickBack).toMatchObject({ totalExpected: 4, perfect: 3, missed: 1, meanAbsDeviationMs: 0 });
    expect(s.withoutDrift).toMatchObject({ verdict: 'dragging', scoredHits: 8 });
  });
});

describe('analyzeDrift', () => {
  it('calls jittery but centred playing steady', () => {
    const a = analyzeDrift(trace([5, -8, 3, -2, 6, -4, 2, -7, 4, -3, 8, -5]));
    expect(a.verdict).toBe('steady');
    expect(a.scoredHits).toBe(12);
  });

  it('detects dragging and reports the first/last third means and slope', () => {
    // +4 ms per hit = +16 ms per measure.
    const a = analyzeDrift(trace(Array.from({ length: 12 }, (_, i) => i * 4)));
    expect(a.verdict).toBe('dragging');
    expect(a.firstThirdMeanMs).toBeCloseTo(6);
    expect(a.lastThirdMeanMs).toBeCloseTo(38);
    expect(a.differenceMs).toBeCloseTo(32);
    expect(a.slopeMsPerMeasure).toBeCloseTo(16);
    expect(a.perMeasure.map((m) => m.meanMs)).toEqual([6, 22, 38]);
  });

  it('detects rushing', () => {
    const a = analyzeDrift(trace([0, 2, -1, 1, -5, -8, -10, -12, -20, -25, -22, -30]));
    expect(a.verdict).toBe('rushing');
    expect(a.slopeMsPerMeasure).toBeLessThan(0);
  });

  it('scales the threshold with tolerance', () => {
    // First third avg 0, last third avg +12: dragging at 5 ms threshold, steady at 60/3 = 20 ms.
    const devs = [0, 0, 0, 0, 6, 6, 6, 6, 12, 12, 12, 12];
    expect(analyzeDrift(trace(devs, 15)).verdict).toBe('dragging');
    const loose = analyzeDrift(trace(devs, 60));
    expect(loose.thresholdMs).toBe(20);
    expect(loose.verdict).toBe('steady');
  });

  it('needs at least 6 scored hits, not counting extras or the anchor', () => {
    const extras: TraceHit[] = [0, 1, 2].map((step) => ({ measure: 2, step, deviationMs: 90, result: 'extra' }));
    const t = trace([0, 10, 30, 60, 90], 30, extras);
    t.hits.unshift({ measure: 0, step: 0, deviationMs: 0, result: 'anchor' });
    const a = analyzeDrift(t);
    expect(a.verdict).toBe('insufficient');
    expect(a.scoredHits).toBe(5);
    expect(a.slopeMsPerMeasure).toBeNull();
    expect(analyzeDrift(trace([0, 10, 30, 60, 90, 120])).verdict).toBe('dragging');
  });
});
