import { describe, expect, it } from 'vitest';
import {
  MAX_PLAN_STEPS,
  describeStep,
  mergePlans,
  parsePlan,
  parsePlans,
  tempoSteps,
  type LessonPlan,
  type SetupSnapshot,
} from './plans';

const eighths = Array.from({ length: 8 }, () => ({ ticks: 6, rest: false }));
const step: SetupSnapshot = {
  bpm: 100,
  beatsPerMeasure: 4,
  toleranceMs: 30,
  silenceMeasures: 2,
  snare: eighths,
  hihat: [],
  kick: [{ ticks: 12, rest: false }],
  lengthSeconds: 120,
  countIn: 2,
  metronome: true,
  voice: 'click',
  dropOut: false,
};
const plan = (id: number, name: string, updatedAt = '2026-01-01T10:00:00.000Z'): LessonPlan => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
  name,
  restSeconds: 10,
  steps: [step],
  updatedAt,
});

describe('parsePlans', () => {
  it('round-trips valid plans and trims names', () => {
    const p = plan(1, 'Ladder');
    expect(parsePlans(JSON.stringify([p]))).toEqual([p]);
    expect(parsePlan({ ...p, name: '  Ladder  ' })?.name).toBe('Ladder');
  });

  it('drops plans with a bad snapshot and tolerates corrupt storage', () => {
    const good = plan(1, 'Good');
    const withStep = (patch: Record<string, unknown>) => ({ ...plan(2, 'Bad'), steps: [step, { ...step, ...patch }] });
    const bad = [
      withStep({ bpm: 10 }),
      withStep({ bpm: Number.NaN }),
      withStep({ beatsPerMeasure: 2.5 }),
      withStep({ beatsPerMeasure: 17 }),
      withStep({ toleranceMs: 0 }),
      withStep({ silenceMeasures: 0 }),
      withStep({ lengthSeconds: 45 }),
      withStep({ countIn: 3 }),
      withStep({ voice: 'gong' }),
      withStep({ metronome: 'yes' }),
      // Eight 8ths don't fit a 3/4 measure.
      withStep({ beatsPerMeasure: 3 }),
      withStep({ snare: [{ ticks: 5, rest: false }] }),
      withStep({ snare: Array.from({ length: 201 }, () => ({ ticks: 2, rest: false, tuplet: true })) }),
      withStep({ snare: [{ ticks: 48, rest: true }], kick: [] }),
      withStep({ hihat: [{ ticks: 5, rest: false }] }),
      withStep({ kick: undefined }),
    ];
    expect(parsePlans(JSON.stringify([good, ...bad, null]))).toEqual([good]);
    expect(parsePlans('{oops')).toEqual([]);
    expect(parsePlans(JSON.stringify({ not: 'a list' }))).toEqual([]);
  });

  it('reads plans saved before the hi-hat line, where the snare line was called hands', () => {
    const { snare, hihat: _none, ...rest } = step;
    expect(parsePlan({ ...plan(1, 'Old'), steps: [{ ...rest, hands: snare }] })?.steps[0]).toEqual(step);
  });

  it('accepts a kick-only pattern but bounds the plan itself', () => {
    const p = plan(1, 'Feet');
    expect(parsePlan({ ...p, steps: [{ ...step, snare: [] }] })).not.toBeNull();
    expect(parsePlan({ ...p, id: 'nope' })).toBeNull();
    expect(parsePlan({ ...p, name: '   ' })).toBeNull();
    expect(parsePlan({ ...p, name: 'x'.repeat(81) })).toBeNull();
    expect(parsePlan({ ...p, restSeconds: 121 })).toBeNull();
    expect(parsePlan({ ...p, restSeconds: 1.5 })).toBeNull();
    expect(parsePlan({ ...p, steps: [] })).toBeNull();
    expect(parsePlan({ ...p, steps: Array.from({ length: MAX_PLAN_STEPS + 1 }, () => step) })).toBeNull();
    expect(parsePlan({ ...p, updatedAt: 'yesterday' })).toBeNull();
  });
});

describe('tempoSteps', () => {
  it('steps the tempo up or down from the start, keeping the rest of the setup', () => {
    expect(tempoSteps(step, 90, 5, 4).map((s) => s.bpm)).toEqual([90, 95, 100, 105]);
    expect(tempoSteps(step, 120, -10, 3).map((s) => s.bpm)).toEqual([120, 110, 100]);
    const [first] = tempoSteps(step, 90, 5, 1);
    expect(first).toEqual({ ...step, bpm: 90 });
    expect(first.snare).not.toBe(step.snare);
  });

  it('clamps tempos to 20..400 and the count to 1..MAX_PLAN_STEPS', () => {
    expect(tempoSteps(step, 390, 5, 4).map((s) => s.bpm)).toEqual([390, 395, 400, 400]);
    expect(tempoSteps(step, 30, -5, 4).map((s) => s.bpm)).toEqual([30, 25, 20, 20]);
    expect(tempoSteps(step, 100, 1, 99)).toHaveLength(MAX_PLAN_STEPS);
    expect(tempoSteps(step, 100, 1, 0)).toHaveLength(1);
  });
});

describe('describeStep', () => {
  it('summarizes tempo, meter, pattern and length', () => {
    expect(describeStep(step)).toBe('100 BPM · 4/4 · 8ths + kick · 2 min');
    expect(describeStep({ ...step, kick: [], lengthSeconds: 0 })).toBe('100 BPM · 4/4 · 8ths · until you stop');
    expect(describeStep({ ...step, snare: [], hihat: eighths })).toBe('100 BPM · 4/4 · Hi-hat + kick only · 2 min');
  });
});

describe('mergePlans', () => {
  it('keeps every plan once, the newer copy winning, sorted by name', () => {
    const old = plan(1, 'Old name', '2026-01-01T10:00:00.000Z');
    const renamed = plan(1, 'Renamed', '2026-01-02T10:00:00.000Z');
    const cloudOnly = plan(2, 'Accents');
    const localOnly = plan(3, 'Zebra');
    expect(mergePlans([old, cloudOnly], [renamed, localOnly])).toEqual([cloudOnly, renamed, localOnly]);
    expect(mergePlans([renamed], [old])).toEqual([renamed]);
  });
});
