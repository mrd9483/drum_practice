import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from './history';
import { personalBests, sessionGroups, tempoLadder } from './progress';

function entry(over: Partial<HistoryEntry> & { date: string }): HistoryEntry {
  return {
    bpm: 100,
    beatsPerMeasure: 4,
    subdivision: 1,
    pattern: '4× q',
    toleranceMs: 30,
    endedEarly: false,
    totalExpected: 32,
    perfect: 0,
    early: 0,
    late: 0,
    missed: 0,
    extra: 0,
    measuresPlayed: 8,
    meanAbsDeviationMs: 20,
    percent: { perfect: 80, early: 10, late: 10, missed: 0 },
    ...over,
  };
}
const pct = (perfect: number) => ({ perfect, early: 0, late: 100 - perfect, missed: 0 });

describe('personalBests', () => {
  it('keeps the best of each measure per pattern + tempo, with when it was set', () => {
    const [bests, ...rest] = personalBests([
      entry({ date: '2026-01-01T10:00:00Z', percent: pct(70), meanAbsDeviationMs: 12, evenness: { snare: 91 } }),
      entry({ date: '2026-01-02T10:00:00Z', percent: pct(85), meanAbsDeviationMs: 18 }),
      entry({ date: '2026-01-03T10:00:00Z', percent: pct(85), meanAbsDeviationMs: 15, evenness: { snare: 88, hihat: 80 } }),
    ]);
    expect(rest).toEqual([]);
    expect(bests).toMatchObject({
      key: '4× q @ 100 BPM',
      sessions: 3,
      // A tie keeps the first time it was reached.
      perfectPct: { value: 85, date: '2026-01-02T10:00:00Z' },
      meanDeviationMs: { value: 12, date: '2026-01-01T10:00:00Z' },
      // Each drum keeps its own best.
      evenness: {
        snare: { value: 91, date: '2026-01-01T10:00:00Z' },
        hihat: { value: 80, date: '2026-01-03T10:00:00Z' },
      },
      lastPlayed: '2026-01-03T10:00:00Z',
    });
  });

  it('ignores stopped and very short sessions, and separates tempos', () => {
    const bests = personalBests([
      entry({ date: '2026-01-01T10:00:00Z', percent: pct(99), endedEarly: true }),
      entry({ date: '2026-01-02T10:00:00Z', percent: pct(99), totalExpected: 8 }),
      entry({ date: '2026-01-03T10:00:00Z', percent: pct(75) }),
      entry({ date: '2026-01-04T10:00:00Z', percent: pct(60), bpm: 120 }),
    ]);
    expect(bests.map((b) => [b.key, b.perfectPct.value, b.evenness])).toEqual([
      ['4× q @ 120 BPM', 60, {}],
      ['4× q @ 100 BPM', 75, {}],
    ]);
  });
});

describe('tempoLadder', () => {
  const sessions = [
    entry({ date: '2026-01-01T10:00:00Z', bpm: 90, percent: pct(95) }),
    entry({ date: '2026-01-02T10:00:00Z', bpm: 100, percent: pct(91) }),
    entry({ date: '2026-01-05T10:00:00Z', bpm: 100, percent: pct(93) }),
    entry({ date: '2026-01-03T10:00:00Z', bpm: 110, percent: pct(84) }),
    entry({ date: '2026-01-04T10:00:00Z', bpm: 120, percent: pct(70) }),
    entry({ date: '2026-01-04T10:00:00Z', bpm: 140, percent: pct(99), endedEarly: true }),
    entry({ date: '2026-01-06T10:00:00Z', pattern: '4× 8 8', bpm: 80, percent: pct(60) }),
  ];

  it('finds the fastest tempo at the threshold and the closest attempt above it', () => {
    const [quarters, eighths] = tempoLadder(sessions, 90);
    expect(quarters).toMatchObject({
      pattern: '4× q',
      sessions: 5,
      highest: { bpm: 100, perfectPct: 91, date: '2026-01-02T10:00:00Z' },
      next: { bpm: 110, perfectPct: 84 },
    });
    expect(eighths).toMatchObject({ pattern: '4× 8 8', highest: null, next: { bpm: 80, perfectPct: 60 } });
  });

  it('moves with the threshold', () => {
    expect(tempoLadder(sessions, 80)[0].highest?.bpm).toBe(110);
    expect(tempoLadder(sessions, 96).find((r) => r.pattern === '4× q')).toMatchObject({
      highest: null,
      next: { bpm: 90, perfectPct: 95 },
    });
  });
});

describe('sessionGroups', () => {
  it('lists pattern + tempo combinations, most played first', () => {
    expect(
      sessionGroups([
        entry({ date: '2026-01-01T10:00:00Z' }),
        entry({ date: '2026-01-02T10:00:00Z', bpm: 120 }),
        entry({ date: '2026-01-03T10:00:00Z' }),
      ]).map((g) => [g.key, g.sessions]),
    ).toEqual([
      ['4× q @ 100 BPM', 2],
      ['4× q @ 120 BPM', 1],
    ]);
  });
});
