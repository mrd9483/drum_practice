import { describe, expect, it } from 'vitest';
import type { Summary } from './engine';
import { defaultConfig } from './config';
import {
  MAX_TRACED_HISTORY,
  addHistoryEntry,
  compareKey,
  entryOffset,
  entryTrace,
  makeHistoryEntry,
  parseHistory,
  patternString,
  sameSettings,
  type HistoryEntry,
} from './history';

const summary: Summary = {
  totalExpected: 16,
  perfect: 10,
  early: 3,
  late: 2,
  missed: 1,
  extra: 4,
  percent: { perfect: 62.5, early: 18.8, late: 12.5, missed: 6.3 },
  measuresPlayed: 4,
  meanAbsDeviationMs: 14.2,
  hits: [
    { time: 1000, result: 'perfect', deviationMs: 0, measure: 0, step: 0, anchor: true },
    { time: 1680.4, result: 'late', deviationMs: 13.6, measure: 0, step: 2 },
    { time: 1700, result: 'extra', deviationMs: 33.2, measure: 0, step: 2 },
    { time: 2290, result: 'early', deviationMs: -43.49, measure: 1, step: 0 },
  ],
  missedNotes: [{ measure: 1, step: 2 }],
};

const pat = (s: string): boolean[] => [...s].map((c) => c === 'x');

describe('patternString', () => {
  it('lists note values, with triplet groups and rests', () => {
    expect(patternString(pat('x-xx--'), 3)).toBe('3[8 8r 8] q');
    expect(patternString(pat('x-xxx---'), 4)).toBe('8 16 16 q');
    expect(patternString(pat('-x-x'), 4)).toBe('16r 8 16');
  });

  it('writes a repeated beat cell once with its count', () => {
    expect(patternString(pat('x--xx--xx--x'), 4)).toBe('3× 8. 16');
    expect(patternString(pat('x--xx-x--xx-'), 6)).toBe('2× 8 3[16 16 16r]');
  });
});

describe('history serialization', () => {
  const entryAt = (iso: string) =>
    makeHistoryEntry(defaultConfig(), summary, new Date(iso), false, { kind: 'keyboard', offsetMs: -18 });

  it('round-trips through JSON and returns newest first', () => {
    const older = entryAt('2026-01-01T10:00:00Z');
    const newer = entryAt('2026-02-01T10:00:00Z');
    const parsed = parseHistory(JSON.stringify([older, newer]));
    expect(parsed).toEqual([newer, older]);
    expect(parsed[0]).toMatchObject({ bpm: 90, pattern: '4× q', perfect: 10, missed: 1 });
  });

  it('drops malformed entries and tolerates corrupt storage', () => {
    const good = entryAt('2026-01-01T10:00:00Z');
    const raw = JSON.stringify([good, { date: 'nope' }, { ...good, perfect: 'ten' }, null]);
    expect(parseHistory(raw)).toEqual([good]);
    expect(parseHistory('{oops')).toEqual([]);
    expect(parseHistory(JSON.stringify({ not: 'a list' }))).toEqual([]);
  });

  it('marks accents in the pattern text and keeps them with the per-hit data', () => {
    expect(patternString(pat('xxxxxxxx'), 2, pat('x-x-x-x-'))).toBe('4× >8 8');
    expect(patternString(pat('xxxx'), 1, pat('x---'))).toBe('>q q q q');
    const config = { ...defaultConfig(), accents: [true, false, false, false] };
    const entry = makeHistoryEntry(config, summary, new Date('2026-01-01T10:00:00Z'), false, { kind: 'midi', offsetMs: 0 });
    expect(entry.pattern).toBe('>q q q q');
    expect(compareKey(config).pattern).not.toBe(compareKey(defaultConfig()).pattern);
    const [parsed] = parseHistory(JSON.stringify([entry]));
    expect(entryTrace(parsed)?.accents).toEqual([true, false, false, false]);
    const bad = { ...entry, trace: { ...entry.trace, accents: [9] } };
    expect(parseHistory(JSON.stringify([bad]))[0].trace).toBeUndefined();
  });

  it('keeps MIDI intensity per hit and the session evenness', () => {
    const velocities = [100, 96, 30, 104];
    const midi: Summary = { ...summary, hits: summary.hits.map((h, i) => ({ ...h, velocity: velocities[i] })) };
    const entry = makeHistoryEntry(defaultConfig(), midi, new Date('2026-01-01T10:00:00Z'), false, { kind: 'midi', offsetMs: 0 });
    // 3 non-extra hits: below the minimum for an evenness score.
    expect(entry.evenness).toBeUndefined();
    const [parsed] = parseHistory(JSON.stringify([entry]));
    expect(entryTrace(parsed)?.hits.map((h) => h.velocity)).toEqual(velocities);
    // Keyboard hits stay 4-element tuples.
    expect(entryAt('2026-01-01T10:00:00Z').trace?.hits.every((h) => h.length === 4)).toBe(true);
  });

  it('records evenness for MIDI sessions with enough hits and drops invalid stored values', () => {
    const hits = Array.from({ length: 8 }, (_, i) => ({
      time: 1000 + i * 500,
      result: 'perfect' as const,
      deviationMs: 0,
      measure: Math.floor(i / 4),
      step: i % 4,
      velocity: 90,
    }));
    const entry = makeHistoryEntry(defaultConfig(), { ...summary, hits }, new Date('2026-01-01T10:00:00Z'), false, {
      kind: 'midi',
      offsetMs: 0,
    });
    expect(entry.evenness).toEqual({ snare: 100 });
    const bad = { ...entry, evenness: { snare: 140, hihat: 90, cowbell: 80 } };
    expect(parseHistory(JSON.stringify([bad]))[0].evenness).toEqual({ hihat: 90 });
    // Sessions saved with a single score read it as the snare's.
    const { evenness: _split, ...old } = entry;
    expect(parseHistory(JSON.stringify([{ ...old, evennessPct: 87.5 }]))[0].evenness).toEqual({ snare: 87.5 });
    const badVelocity = { ...entry, trace: { ...entry.trace, hits: [[0, 0, 0, 'p', 300]] } };
    expect(parseHistory(JSON.stringify([badVelocity]))[0].trace).toBeUndefined();
  });

  it('prepends new entries and caps the length', () => {
    const a = entryAt('2026-01-01T10:00:00Z');
    const b = entryAt('2026-01-02T10:00:00Z');
    const c = entryAt('2026-01-03T10:00:00Z');
    expect(addHistoryEntry([b, a], c, 2)).toEqual([c, b]);
  });

  it('stores compact per-hit data that reopens as a chartable trace', () => {
    const reopened = parseHistory(JSON.stringify([entryAt('2026-01-01T10:00:00Z')]));
    expect(entryTrace(reopened[0])).toEqual({
      stepsPerMeasure: defaultConfig().steps.length,
      toleranceMs: defaultConfig().toleranceMs,
      hits: [
        { measure: 0, step: 0, deviationMs: 0, result: 'anchor' },
        { measure: 0, step: 2, deviationMs: 14, result: 'late' },
        { measure: 0, step: 2, deviationMs: 33, result: 'extra' },
        { measure: 1, step: 0, deviationMs: -43, result: 'early' },
      ],
      missed: [{ measure: 1, step: 2 }],
    });
  });

  it('keeps per-hit data only on the newest entries', () => {
    let current: HistoryEntry[] = [];
    for (let day = 1; day <= MAX_TRACED_HISTORY + 2; day++) {
      const iso = new Date(Date.UTC(2026, 0, day, 10)).toISOString();
      current = addHistoryEntry(current, entryAt(iso));
    }
    expect(current).toHaveLength(MAX_TRACED_HISTORY + 2);
    expect(current.slice(0, MAX_TRACED_HISTORY).every((e) => e.trace !== undefined)).toBe(true);
    expect(current.slice(MAX_TRACED_HISTORY).map((e) => 'trace' in e)).toEqual([false, false]);
    expect(current[MAX_TRACED_HISTORY]).toMatchObject({ perfect: 10, bpm: 90 });
  });

  it('parses entries saved before per-hit data existed, and drops only a corrupt trace', () => {
    const { trace: _omit, ...old } = entryAt('2026-01-01T10:00:00Z');
    const corrupt = { ...entryAt('2026-01-02T10:00:00Z'), trace: { steps: 8, hits: [[0, 'x']], missed: [] } };
    const parsed = parseHistory(JSON.stringify([old, corrupt]));
    expect(parsed).toHaveLength(2);
    expect(parsed.map(entryTrace)).toEqual([null, null]);
    expect(parsed[1]).toEqual(old);
  });

  it('keeps the applied input offset, and parses entries saved before it was recorded', () => {
    const { inputKind: _kind, offsetMs: _offset, ...old } = entryAt('2026-01-01T10:00:00Z');
    const current = entryAt('2026-01-02T10:00:00Z');
    const badKind = { ...entryAt('2026-01-03T10:00:00Z'), inputKind: 'piano' };
    const halfMissing = { ...entryAt('2026-01-04T10:00:00Z'), offsetMs: undefined };
    const parsed = parseHistory(JSON.stringify([old, current, badKind, halfMissing]));
    expect(parsed).toHaveLength(4);
    expect(parsed.map(entryOffset)).toEqual([null, null, { kind: 'keyboard', offsetMs: -18 }, null]);
    expect(parsed.slice(0, 2).map((e) => 'inputKind' in e)).toEqual([false, false]);
    expect(parsed[3]).toEqual(old);
  });

  const timedAt = (iso: string, dropMeasure?: number, returnMeasure?: number) =>
    makeHistoryEntry(
      { ...defaultConfig(), lengthMeasures: 30 },
      summary,
      new Date(iso),
      false,
      { kind: 'keyboard', offsetMs: 0 },
      {
        lengthLabel: '1 min',
        ...(dropMeasure === undefined ? {} : { dropMeasure }),
        ...(returnMeasure === undefined ? {} : { returnMeasure }),
      },
    );

  it('stores the fixed length and drop-out measure, and drops invalid ones on parse', () => {
    const timed = timedAt('2026-01-05T10:00:00Z', 15, 28);
    expect(timed).toMatchObject({ lengthMeasures: 30, lengthLabel: '1 min', dropMeasure: 15, returnMeasure: 28 });
    expect('lengthMeasures' in entryAt('2026-01-01T10:00:00Z')).toBe(false);
    const badLength = { ...timedAt('2026-01-04T10:00:00Z', 15), lengthMeasures: 0 };
    const badDrop = { ...timedAt('2026-01-03T10:00:00Z'), dropMeasure: 30 };
    const parsed = parseHistory(JSON.stringify([timed, badLength, badDrop]));
    expect(parsed[0]).toEqual(timed);
    expect(parsed[1]).not.toHaveProperty('lengthMeasures');
    expect(parsed[1]).not.toHaveProperty('lengthLabel');
    expect(parsed[1]).not.toHaveProperty('dropMeasure');
    expect(parsed[2]).toMatchObject({ lengthMeasures: 30, lengthLabel: '1 min' });
    expect(parsed[2]).not.toHaveProperty('dropMeasure');
  });

  it('drops a click-return measure that does not lie between the drop and the end', () => {
    const early = timedAt('2026-01-05T10:00:00Z', 15, 15);
    const past = timedAt('2026-01-04T10:00:00Z', 15, 30);
    const parsed = parseHistory(JSON.stringify([early, past]));
    expect(parsed.map((e) => [e.dropMeasure, 'returnMeasure' in e])).toEqual([
      [15, false],
      [15, false],
    ]);
  });

  it('compares sessions by tempo, pattern, meter and length', () => {
    const key = compareKey({ ...defaultConfig(), lengthMeasures: 30 });
    expect(sameSettings(timedAt('2026-01-05T10:00:00Z'), key)).toBe(true);
    expect(sameSettings(entryAt('2026-01-05T10:00:00Z'), key)).toBe(false); // untimed
    expect(sameSettings(entryAt('2026-01-05T10:00:00Z'), compareKey(defaultConfig()))).toBe(true);
    expect(sameSettings({ ...timedAt('2026-01-05T10:00:00Z'), bpm: 91 }, key)).toBe(false);
    expect(sameSettings({ ...timedAt('2026-01-05T10:00:00Z'), pattern: `${key.pattern} 8` }, key)).toBe(false);
  });
});
