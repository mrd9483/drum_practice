import { describe, expect, it } from 'vitest';
import { compareKick, traceFromSummary } from '../analysis';
import { configPattern, entryTrace, makeHistoryEntry, parseHistory } from '../history';
import { toKitSteps, type NoteEntry } from '../notation/pattern';
import { KitSession } from './kit';
import type { SessionConfig } from './types';

/**
 * 120 BPM in 4/4 on an 8th-note grid (stepMs = 250, measureMs = 2000): hi-hat on every 8th,
 * snare on beats 2 and 4, kick on beats 1 and 3.
 */
const groove = (overrides: Partial<SessionConfig> = {}): SessionConfig => ({
  bpm: 120,
  beatsPerMeasure: 4,
  subdivision: 2,
  steps: [false, false, true, false, false, false, true, false],
  hihatSteps: [true, true, true, true, true, true, true, true],
  kickSteps: [true, false, false, false, true, false, false, false],
  toleranceMs: 30,
  silenceMeasures: 2,
  ...overrides,
});

describe('KitSession', () => {
  it('matches each hit only to notes of its own line, even when another line has a nearer note', () => {
    const s = new KitSession(groove());
    s.start(10000);
    // 200 ms after beat 1: the hi-hat's 8th at +250 is nearer, but the kick's nearest note is beat 1.
    expect(s.hit(10200, 'kick')).toMatchObject({ result: 'late', deviationMs: 200, step: 0, voice: 'kick' });
    expect(s.hit(10260, 'hihat')).toMatchObject({ result: 'perfect', deviationMs: 10, step: 1, voice: 'hihat' });
    // Snare notes are only on beats 2 and 4: a snare hit near the "and" of 1 is far early for beat 2.
    expect(s.hit(10280, 'snare')).toMatchObject({ result: 'early', deviationMs: -220, step: 2 });
    expect(s.hit(10560, 'snare')?.voice).toBeUndefined();
  });

  it('anchors the grid for every line on the first hit, whichever line it is', () => {
    const s = new KitSession(groove());
    expect(s.hit(5000, 'kick')).toMatchObject({ anchor: true, step: 0, voice: 'kick' });
    expect(s.gridOrigin).toBe(5000);
    expect(s.hit(5250, 'hihat')).toMatchObject({ result: 'perfect', deviationMs: 0, step: 1 });
    expect(s.hit(5500, 'snare')).toMatchObject({ result: 'perfect', deviationMs: 0, step: 2 });
  });

  it('counts every line over the same measures, including lines that were never played', () => {
    const s = new KitSession(groove());
    s.start(0);
    for (let i = 0; i < 16; i++) s.hit(i * 250, 'hihat'); // two measures of hi-hat only
    const sum = s.summary();
    expect(sum.measuresPlayed).toBe(2);
    expect(sum.totalExpected).toBe(16 + 4 + 4);
    expect(sum.perfect).toBe(16);
    expect(sum.missed).toBe(8);
    expect(sum.missedNotes.filter((m) => m.voice === 'kick')).toHaveLength(4);
    expect(sum.missedNotes.filter((m) => m.voice === undefined)).toHaveLength(4);
  });

  it('counts a hit for a missing line on the snare line, or on the only line there is', () => {
    const snareOnly = new KitSession(groove({ steps: new Array(8).fill(true), hihatSteps: undefined, kickSteps: undefined }));
    snareOnly.start(0);
    expect(snareOnly.hit(250, 'kick')).toMatchObject({ result: 'perfect', step: 1 });
    expect(snareOnly.hit(500, 'hihat')?.voice).toBeUndefined();

    const kickOnly = new KitSession(groove({ steps: new Array(8).fill(false), hihatSteps: undefined }));
    kickOnly.start(0);
    expect(kickOnly.hit(1000, 'snare')).toMatchObject({ result: 'perfect', step: 4, voice: 'kick' });
  });

  it('ends a fixed-length session after the last match window of any line', () => {
    const s = new KitSession(groove({ lengthMeasures: 1, hihatSteps: undefined }));
    s.start(0);
    // Snare: last note at 1500, window ends halfway to 2500 (2000); kick: last at 1000 (1500).
    expect(s.endTime).toBe(2000);
    expect(s.isFinished(1900)).toBe(false);
    expect(s.isFinished(2001)).toBe(true);
  });
});

describe('lines on the shared grid', () => {
  const q: NoteEntry = { ticks: 12, rest: false };
  const qr: NoteEntry = { ticks: 12, rest: true };
  const e8: NoteEntry = { ticks: 6, rest: false };
  it('uses the finest subdivision any line needs', () => {
    const { subdivision, steps, hihatSteps, kickSteps } = toKitSteps(
      { snare: [qr, q, qr, q], hihat: [e8, e8, e8, e8, e8, e8, e8, e8], kick: [q, qr, q, qr] },
      4,
    );
    expect(subdivision).toBe(2);
    expect(steps).toEqual([false, false, true, false, false, false, true, false]);
    expect(hihatSteps.every(Boolean)).toBe(true);
    expect(kickSteps).toEqual([true, false, false, false, true, false, false, false]);
  });

  it('names every line in the pattern and keeps them through a stored session', () => {
    const cfg = groove();
    expect(configPattern(cfg)).toBe('2× qr q | hi-hat 4× 8 8 | kick 2× q qr');
    expect(configPattern({ ...cfg, steps: new Array(8).fill(false) })).toBe('hi-hat 4× 8 8 | kick 2× q qr');
    const s = new KitSession(cfg);
    s.start(0);
    for (let i = 0; i < 16; i++) s.hit(i * 250 + 3, 'hihat');
    for (let m = 0; m < 2; m++) {
      for (const at of [500, 1500]) s.hit(m * 2000 + at - 4, 'snare');
      for (const at of [0, 1000]) s.hit(m * 2000 + at + 25, 'kick');
    }
    const sum = s.summary();
    const entry = makeHistoryEntry(cfg, sum, new Date('2026-12-13T10:00:00Z'), false, { kind: 'midi', offsetMs: 0 });
    const [stored] = parseHistory(JSON.stringify([entry]));
    const trace = entryTrace(stored);
    expect(trace?.hits.filter((h) => h.voice === 'hihat')).toHaveLength(16);
    expect(trace?.hits.filter((h) => h.voice === 'kick')).toHaveLength(4);
    expect(trace).toEqual(traceFromSummary(sum, cfg));
    expect(compareKick(trace!)).toBeNull(); // only 4 kick hits: too few to compare
  });

  it('compares the kick with the hands, and lists the snare and hi-hat once both have enough hits', () => {
    const cfg = groove({
      steps: [true, false, true, false, true, false, true, false],
      kickSteps: [true, false, true, false, true, false, true, false],
    });
    const s = new KitSession(cfg);
    s.start(0);
    for (let i = 0; i < 16; i++) s.hit(i * 250 + 2, 'hihat');
    for (let i = 0; i < 8; i++) s.hit(i * 500 - 4, 'snare');
    for (let i = 0; i < 8; i++) s.hit(i * 500 + 20, 'kick');
    const c = compareKick(traceFromSummary(s.summary(), cfg));
    expect(c).toMatchObject({ kickMeanMs: 20, snareMeanMs: -4, hihatMeanMs: 2, kickHits: 8, handsHits: 24 });
    expect(c?.handsMeanMs).toBeCloseTo(0);
    expect(c?.differenceMs).toBeCloseTo(20);
  });
});
