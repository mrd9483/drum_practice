import { describe, expect, it } from 'vitest';
import { TimingSession, validateConfig } from './session';
import type { SessionConfig } from './types';

/** 120 BPM quarters in 4/4: stepMs = 500, measureMs = 2000. */
const quarters = (overrides: Partial<SessionConfig> = {}): SessionConfig => ({
  bpm: 120,
  beatsPerMeasure: 4,
  subdivision: 1,
  steps: [true, true, true, true],
  toleranceMs: 30,
  silenceMeasures: 8,
  ...overrides,
});

describe('grid anchoring', () => {
  it('aligns the first hit to the first active step when it is not step 0', () => {
    // 8th notes at 120 BPM: stepMs = 250; active steps 2 and 4.
    const s = new TimingSession(
      quarters({ subdivision: 2, steps: [false, false, true, false, true, false, false, false] }),
    );
    expect(s.started).toBe(false);
    const first = s.hit(10000);
    expect(first).toEqual({ time: 10000, result: 'perfect', deviationMs: 0, measure: 0, step: 2, anchor: true });
    expect(s.gridOrigin).toBe(9500);

    expect(s.hit(10500)).toMatchObject({ result: 'perfect', deviationMs: 0, measure: 0, step: 4 });
    expect(s.hit(12010)).toMatchObject({ result: 'perfect', deviationMs: 10, measure: 1, step: 2 });
  });
});

describe('explicit origin (count-in)', () => {
  it('scores the first hit normally and includes it in the mean deviation', () => {
    const s = new TimingSession(quarters());
    s.start(5000);
    expect(s.started).toBe(true);
    expect(s.gridOrigin).toBe(5000);
    const first = s.hit(4960);
    expect(first).toEqual({ time: 4960, result: 'early', deviationMs: -40, measure: 0, step: 0 });
    expect(s.hit(5510)).toMatchObject({ result: 'perfect', deviationMs: 10, step: 1 });
    expect(s.summary()).toMatchObject({ early: 1, perfect: 1, meanAbsDeviationMs: 25 });
  });

  it('ignores hits before note 0\'s window, e.g. during the count-in', () => {
    // 8ths, notes at steps 2 and 6: note 0 at 5500, previous measure's last note at 4500.
    const s = new TimingSession(quarters({ subdivision: 2, steps: [false, false, true, false, false, false, true, false] }));
    s.start(5000);
    expect(s.hit(3000)).toBeNull();
    expect(s.hit(4999)).toBeNull();
    expect(s.hit(5000)).toMatchObject({ result: 'early', deviationMs: -500, measure: 0, step: 2 });
    expect(s.summary().hits).toHaveLength(1);
  });

  it('ignored hits do not delay the end of the session', () => {
    const s = new TimingSession(quarters({ silenceMeasures: 2 }));
    s.start(5000);
    s.hit(4000);
    expect(s.isFinished(8999)).toBe(false);
    expect(s.isFinished(9000)).toBe(true);
  });

  it('finishes a session with no hits after the silence and summarizes to zeros', () => {
    const s = new TimingSession(quarters({ silenceMeasures: 2 }));
    s.start(5000);
    expect(s.missedSoFar(20000)).toBe(0);
    expect(s.isFinished(8999)).toBe(false);
    expect(s.isFinished(9000)).toBe(true);
    expect(s.summary()).toEqual({
      totalExpected: 0,
      perfect: 0,
      early: 0,
      late: 0,
      missed: 0,
      extra: 0,
      percent: { perfect: 0, early: 0, late: 0, missed: 0 },
      measuresPlayed: 0,
      meanAbsDeviationMs: 0,
      hits: [],
      missedNotes: [],
    });
  });

  it('refuses to start twice', () => {
    const s = new TimingSession(quarters());
    s.start(0);
    expect(() => s.start(10)).toThrow();
  });
});

describe('classification', () => {
  it('treats exactly ±tolerance as perfect and beyond it as early/late', () => {
    const s = new TimingSession(quarters());
    s.hit(1000);
    expect(s.hit(1530)).toMatchObject({ result: 'perfect', deviationMs: 30, step: 1 });
    expect(s.hit(2031)).toMatchObject({ result: 'late', deviationMs: 31, step: 2 });
    expect(s.hit(2470)).toMatchObject({ result: 'perfect', deviationMs: -30, step: 3 });
    expect(s.hit(2969)).toMatchObject({ result: 'early', deviationMs: -31, measure: 1, step: 0 });

    const sum = s.summary();
    // Measure 1 counts in full: its three unplayed notes are misses.
    expect(sum).toMatchObject({ perfect: 3, early: 1, late: 1, missed: 3, extra: 0, totalExpected: 8 });
    // Anchor hit (deviation 0) is excluded from the mean.
    expect(sum.meanAbsDeviationMs).toBe((30 + 31 + 30 + 31) / 4);
  });

  it('marks a second hit on an already-claimed note as extra and excludes it from percentages', () => {
    const s = new TimingSession(quarters());
    s.hit(1000);
    s.hit(1500);
    expect(s.hit(1510)).toMatchObject({ result: 'extra', deviationMs: 10, measure: 0, step: 1 });
    s.hit(2000);
    s.hit(2500);

    const sum = s.summary();
    expect(sum).toMatchObject({ totalExpected: 4, perfect: 4, missed: 0, extra: 1 });
    expect(sum.percent.perfect).toBe(100);
    expect(sum.hits).toHaveLength(5);
  });
});

describe('measure boundaries', () => {
  it('matches hits to the nearest note across the bar line', () => {
    // Last note of measure 0 is at 2500, downbeat of measure 1 at 3000.
    const a = new TimingSession(quarters());
    a.hit(1000);
    expect(a.hit(2740)).toMatchObject({ result: 'late', deviationMs: 240, measure: 0, step: 3 });

    const b = new TimingSession(quarters());
    b.hit(1000);
    expect(b.hit(2760)).toMatchObject({ result: 'early', deviationMs: -240, measure: 1, step: 0 });
  });

  it("matches a late hit just past the bar line to the next measure's downbeat", () => {
    const s = new TimingSession(quarters({ steps: [true, false, false, false] }));
    s.hit(1000);
    expect(s.hit(3040)).toMatchObject({ result: 'late', deviationMs: 40, measure: 1, step: 0 });
    expect(s.hit(4990)).toMatchObject({ result: 'perfect', deviationMs: -10, measure: 2, step: 0 });
  });
});

describe('session end and misses', () => {
  it('counts misses only through the last played measure and ignores the silent tail', () => {
    const s = new TimingSession(quarters());
    s.hit(1000); // m0 s0
    s.hit(1500); // m0 s1
    s.hit(3000); // m1 s0 — last played note

    expect(s.isFinished(18999)).toBe(false);
    expect(s.isFinished(19000)).toBe(true); // exactly 8 * 2000ms after last hit

    const sum = s.summary();
    expect(sum.measuresPlayed).toBe(2);
    expect(sum.totalExpected).toBe(8);
    expect(sum.missed).toBe(5);
    expect(sum.missedNotes).toEqual([
      { measure: 0, step: 2 },
      { measure: 0, step: 3 },
      { measure: 1, step: 1 },
      { measure: 1, step: 2 },
      { measure: 1, step: 3 },
    ]);
    expect(sum.percent).toEqual({ perfect: 37.5, early: 0, late: 0, missed: 62.5 });
  });

  it('measures silence from the latest hit including extras', () => {
    const s = new TimingSession(quarters({ silenceMeasures: 2 }));
    expect(s.isFinished(1e9)).toBe(false);
    s.hit(1000);
    s.hit(1010); // extra
    expect(s.isFinished(5009)).toBe(false);
    expect(s.isFinished(5010)).toBe(true);
  });
});

describe('missedSoFar', () => {
  it('counts a note as missed only after its half-gap window has fully passed', () => {
    const s = new TimingSession(quarters());
    expect(s.missedSoFar(5000)).toBe(0); // not started
    s.hit(1000);
    expect(s.missedSoFar(1750)).toBe(0); // note at 1500: window ends at 1750, not yet past
    expect(s.missedSoFar(1751)).toBe(1);
    s.hit(2000);
    expect(s.missedSoFar(2600)).toBe(1);
    expect(s.missedSoFar(3000)).toBe(2); // note at 2500 window ended at 2750
  });

  it('does not count the silent tail, so the final live count equals summary().missed', () => {
    const s = new TimingSession(quarters());
    // Two measures, missing only the note at 4000 (measure 1, step 2).
    for (const t of [1000, 1500, 2000, 2500, 3000, 3500, 4500]) s.hit(t);
    const end = 4500 + 8 * 2000;
    // Poll like the UI does each frame through the silent tail.
    for (let now = 4500; now <= end; now += 16) {
      expect(s.missedSoFar(now)).toBeLessThanOrEqual(1);
    }
    expect(s.missedSoFar(end)).toBe(1);
    expect(s.isFinished(end)).toBe(true);
    expect(s.summary().missed).toBe(1);
  });

  it('counts skipped measures once the player resumes after a gap', () => {
    const s = new TimingSession(quarters());
    s.hit(1000);
    // Only measure 0's three unplayed notes are in scope while silent.
    expect(s.missedSoFar(6000)).toBe(3);
    s.hit(7000); // measure 3 downbeat: measures 1 and 2 now count
    expect(s.missedSoFar(7300)).toBe(3 + 4 + 4);
    expect(s.missedSoFar(9000)).toBe(14); // measure 3's remaining windows closed
    expect(s.summary().missed).toBe(14);
  });

  it('uses half of the gap to the next note for uneven patterns', () => {
    // Notes at 0 and 500 in each measure; gap after 500 is 1500, so its window is 750.
    const s = new TimingSession(quarters({ steps: [true, true, false, false] }));
    s.hit(0);
    expect(s.missedSoFar(1250)).toBe(0);
    expect(s.missedSoFar(1251)).toBe(1);
  });

  it('un-counts a live miss when a delayed timestamp later claims that note', () => {
    const s = new TimingSession(quarters());
    s.hit(1000);
    expect(s.missedSoFar(1800)).toBe(1);
    expect(s.hit(1740)).toMatchObject({ result: 'late', measure: 0, step: 1 });
    expect(s.missedSoFar(1800)).toBe(0);
  });
});

describe('fixed length (lengthMeasures)', () => {
  // start(5000), 2 measures: notes at 5000..8500; last note's window ends halfway to 9000.
  const fixed = (): TimingSession => {
    const s = new TimingSession(quarters({ lengthMeasures: 2, silenceMeasures: 1 }));
    s.start(5000);
    return s;
  };

  it('counts every note of the length as expected, including unplayed trailing measures', () => {
    const s = fixed();
    s.hit(5000);
    s.hit(5510);
    const sum = s.summary();
    expect(sum).toMatchObject({ measuresPlayed: 2, totalExpected: 8, perfect: 2, missed: 6 });
    expect(sum.percent.missed).toBe(75);
    expect(sum.missedNotes).toHaveLength(6);
    expect(sum.missedNotes.at(-1)).toEqual({ measure: 1, step: 3 });
  });

  it('counts the whole length as missed when started but never played, and nothing when never started', () => {
    const s = fixed();
    expect(s.summary()).toMatchObject({ measuresPlayed: 2, totalExpected: 8, missed: 8 });
    const idle = new TimingSession(quarters({ lengthMeasures: 2 }));
    expect(idle.summary()).toMatchObject({ measuresPlayed: 0, totalExpected: 0, missed: 0 });
  });

  it('ignores hits past the last note\'s match window', () => {
    const s = fixed();
    expect(s.hit(8750)).toMatchObject({ result: 'late', deviationMs: 250, measure: 1, step: 3 });
    expect(s.hit(8751)).toBeNull();
    expect(s.hit(20000)).toBeNull();
    expect(s.summary()).toMatchObject({ totalExpected: 8, late: 1, missed: 7, extra: 0 });
    expect(s.summary().hits).toHaveLength(1);
  });

  it('finishes right after the end time and never on silence', () => {
    const s = new TimingSession(quarters({ lengthMeasures: 2, silenceMeasures: 1 }));
    expect(s.endTime).toBeNull();
    expect(s.isFinished(1e9)).toBe(false);
    s.start(5000);
    expect(s.endTime).toBe(8750);
    expect(s.isFinished(7500)).toBe(false); // 1 measure of silence would end a silence-based session
    expect(s.isFinished(8750)).toBe(false);
    expect(s.isFinished(8751)).toBe(true);
  });

  it('anchors the length at the first hit when there is no explicit start', () => {
    // Notes at steps 0 and 1; the gap after step 1 is 1500ms, so its window is 750ms.
    const s = new TimingSession(quarters({ steps: [true, true, false, false], lengthMeasures: 1 }));
    expect(s.hit(1000)).toMatchObject({ anchor: true });
    expect(s.endTime).toBe(2250);
    expect(s.isFinished(2250)).toBe(false);
    expect(s.isFinished(2251)).toBe(true);
    expect(s.hit(2250)).toMatchObject({ result: 'late', deviationMs: 750, measure: 0, step: 1 });
    expect(s.hit(2251)).toBeNull();
    expect(s.summary()).toMatchObject({ measuresPlayed: 1, totalExpected: 2, perfect: 1, late: 1, missed: 0 });
  });

  it('counts skipped notes as live misses as time passes, but never beyond the length', () => {
    const s = fixed();
    s.hit(5000);
    expect(s.missedSoFar(8750)).toBe(6); // note at 8500: window not yet closed
    expect(s.missedSoFar(8751)).toBe(7);
    expect(s.missedSoFar(1e9)).toBe(7);
    expect(s.summary().missed).toBe(7);
  });

  it('keeps silence-based behavior without a length', () => {
    const s = new TimingSession(quarters({ silenceMeasures: 1 }));
    s.start(5000);
    s.hit(5000);
    expect(s.endTime).toBeNull();
    expect(s.missedSoFar(1e9)).toBe(3);
    expect(s.isFinished(7000)).toBe(true);
    expect(s.hit(9000)).toMatchObject({ measure: 2, step: 0 });
    expect(s.summary()).toMatchObject({ measuresPlayed: 3, totalExpected: 12 });
  });
});

describe('config validation', () => {
  it.each<[string, Partial<SessionConfig>]>([
    ['zero bpm', { bpm: 0 }],
    ['NaN bpm', { bpm: Number.NaN }],
    ['fractional beats', { beatsPerMeasure: 3.5 }],
    ['subdivision 13', { subdivision: 13 }],
    ['fractional subdivision', { subdivision: 2.5 }],
    ['wrong step count', { steps: [true, true, true] }],
    ['no active steps', { steps: [false, false, false, false] }],
    ['negative tolerance', { toleranceMs: -1 }],
    ['zero silence measures', { silenceMeasures: 0 }],
    ['zero length', { lengthMeasures: 0 }],
    ['fractional length', { lengthMeasures: 1.5 }],
    ['NaN length', { lengthMeasures: Number.NaN }],
  ])('rejects %s', (_name, overrides) => {
    const cfg = quarters(overrides);
    expect(validateConfig(cfg)).toEqual(expect.any(String));
    expect(() => new TimingSession(cfg)).toThrow(/Invalid session config/);
  });

  it('accepts a valid config', () => {
    expect(validateConfig(quarters())).toBeNull();
  });

  it('accepts 12 steps per beat', () => {
    expect(validateConfig(quarters({ subdivision: 12, steps: Array.from({ length: 48 }, (_, i) => i % 12 === 0) }))).toBeNull();
  });
});
