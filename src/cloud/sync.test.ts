import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from '../history';
import { mergeHistories } from './sync';

const base: HistoryEntry = {
  date: '2026-01-01T10:00:00Z',
  bpm: 100,
  beatsPerMeasure: 4,
  subdivision: 1,
  pattern: '4× q',
  toleranceMs: 30,
  endedEarly: false,
  totalExpected: 32,
  perfect: 32,
  early: 0,
  late: 0,
  missed: 0,
  extra: 0,
  measuresPlayed: 8,
  meanAbsDeviationMs: 5,
  percent: { perfect: 100, early: 0, late: 0, missed: 0 },
};
const at = (id: string | undefined, day: number, trace = false): HistoryEntry => ({
  ...base,
  ...(id ? { id } : {}),
  date: `2026-01-0${day}T10:00:00Z`,
  ...(trace ? { trace: { steps: 4, hits: [], missed: [] } } : {}),
});

describe('mergeHistories', () => {
  it('keeps cloud sessions plus local ones the cloud lacks, newest first, without duplicates', () => {
    const cloud = [at('a', 3), at('b', 1)];
    const local = [at('c', 4), at('a', 3), at(undefined, 2)];
    expect(mergeHistories(cloud, local).map((e) => [e.id ?? '(local only)', e.date.slice(8, 10)])).toEqual([
      ['c', '04'],
      ['a', '03'],
      ['(local only)', '02'],
      ['b', '01'],
    ]);
  });

  it('prefers a local copy that still has per-hit data', () => {
    const [merged] = mergeHistories([at('a', 1)], [at('a', 1, true)]);
    expect(merged.trace).toBeDefined();
    expect(mergeHistories([at('a', 1)], [at('a', 1)])[0].trace).toBeUndefined();
  });
});
