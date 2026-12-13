import { describe, expect, it } from 'vitest';
import {
  canAppend,
  entryFor,
  fitEntries,
  entryToken,
  fromSteps,
  isValidEntryList,
  paddingFor,
  parseEntries,
  PRESETS,
  presetEntries,
  toSteps,
  type NoteEntry,
} from './pattern';

const n = (ticks: number, rest = false): NoteEntry => ({ ticks, rest });
const t = (ticks: number, rest = false): NoteEntry => ({ ticks, rest, tuplet: true });
const grid = (steps: boolean[]): string => steps.map((s) => (s ? 'x' : '-')).join('');

describe('toSteps', () => {
  it.each([
    ['quarters', 1, 'xxxx'],
    ['eighths', 2, 'xxxxxxxx'],
    ['sixteenths', 4, 'x'.repeat(16)],
    ['triplets', 3, 'x'.repeat(12)],
    ['gallop', 4, 'x-xx'.repeat(4)],
    ['shuffle', 3, 'x-x'.repeat(4)],
    ['syncopated', 2, 'xx-x'.repeat(2)],
    ['dotted', 4, 'x--x'.repeat(4)],
  ])('maps the %s preset in 4/4 to subdivision %i', (id, subdivision, steps) => {
    const out = toSteps(presetEntries(id, 4), 4);
    expect(out.subdivision).toBe(subdivision);
    expect(grid(out.steps)).toBe(steps);
  });

  it('uses the finest grid only when triplets and 16ths are mixed', () => {
    // Beat 1: 8th triplets (0, 4, 8); beat 2: 16ths (12, 15, 18, 21) → every tick.
    const mixed = [t(4), t(4), t(4), n(3), n(3), n(3), n(3)];
    const out = toSteps(mixed, 2);
    expect(out.subdivision).toBe(12);
    expect(grid(out.steps)).toBe('x---x---x---' + 'x--x--x--x--');
    // An 8th followed by 16th triplets needs sixths of a beat.
    expect(toSteps([n(6), t(2), t(2), t(2, true)], 1)).toEqual({
      subdivision: 6,
      steps: [true, false, false, true, true, false],
      accents: [false, false, false, false, false, false],
    });
  });

  it('places onsets after explicit rests and yields an empty grid for silence', () => {
    expect(grid(toSteps([n(12, true), n(6, true), n(6)], 3).steps)).toBe('---x--');
    expect(toSteps([], 3)).toEqual({ subdivision: 1, steps: [false, false, false], accents: [false, false, false] });
  });

  it('marks the steps of accented notes', () => {
    const out = toSteps(presetEntries('accented-eighths', 2), 2);
    expect(grid(out.steps)).toBe('xxxx');
    expect(grid(out.accents)).toBe('x-x-');
    expect(grid(toSteps([{ ticks: 6, rest: false }, { ticks: 6, rest: false, accent: true }], 1).accents)).toBe('-x');
  });

  it('round-trips with fromSteps for every preset in odd and even meters', () => {
    for (const p of PRESETS) {
      for (const beats of [3, 4, 5]) {
        const { subdivision, steps } = toSteps(presetEntries(p.id, beats), beats);
        const back = toSteps(fromSteps(steps, subdivision), beats);
        expect({ subdivision: back.subdivision, steps: back.steps }, `${p.id} in ${beats}/4`).toEqual({
          subdivision,
          steps,
        });
      }
    }
  });
});

describe('triplet groups', () => {
  it('starts 8th triplets only on a beat and 16th triplets only on an 8th', () => {
    expect(canAppend([], 4, t(4))).toBe(true);
    expect(canAppend([n(6)], 4, t(4))).toBe(false);
    expect(canAppend([n(6)], 4, t(2))).toBe(true);
    expect(canAppend([n(3)], 4, t(2))).toBe(false);
  });

  it('only accepts the same triplet value until the group of three is complete', () => {
    const open = [t(4), t(4, true)];
    expect(canAppend(open, 4, t(4))).toBe(true);
    expect(canAppend(open, 4, n(12))).toBe(false);
    expect(canAppend(open, 4, t(2))).toBe(false);
    expect(canAppend([...open, t(4)], 4, n(12))).toBe(true);
  });

  it('accepts an open group only at the end of the list', () => {
    expect(isValidEntryList([n(12), t(4)], 4)).toBe(true);
    expect(isValidEntryList([t(4), n(12)], 4)).toBe(false);
    expect(isValidEntryList([n(6), t(4), t(4), t(4)], 4)).toBe(false);
  });

  it('pads an open group with triplet rests before the plain rests', () => {
    expect(paddingFor([t(2)], 1)).toEqual([t(2, true), t(2, true), n(6, true)]);
  });
});

describe('palette entries', () => {
  it('has no dotted 16ths or dotted triplets', () => {
    expect(entryFor('8', true, false)).toEqual(n(9));
    expect(entryFor('16', true, false)).toBeNull();
    expect(entryFor('8t', true, false)).toBeNull();
    expect(entryFor('q', false, true)).toEqual(n(12, true));
  });
});

describe('accents', () => {
  it('stores accents only on notes and rejects malformed values', () => {
    expect(parseEntries([{ ticks: 12, rest: false, accent: true }, { ticks: 12, rest: true, accent: true }])).toEqual([
      { ticks: 12, rest: false, accent: true },
      n(12, true),
    ]);
    expect(parseEntries([{ ticks: 12, rest: false, accent: 'yes' }])).toBeNull();
  });

  it('writes accents as ">" in tokens and keeps them when a note is shortened', () => {
    expect(entryToken({ ticks: 3, rest: false, accent: true })).toBe('>16');
    expect(fitEntries([n(24), { ticks: 24, rest: false, accent: true }], 3)).toEqual([
      n(24),
      { ticks: 12, rest: false, accent: true },
    ]);
  });
});

describe('implicit padding', () => {
  it('fills to the beat with small rests, then whole beats', () => {
    expect(paddingFor([], 4)).toEqual([n(48, true)]);
    expect(paddingFor([n(9)], 3)).toEqual([n(3, true), n(12, true), n(12, true)]);
    expect(paddingFor([n(12)], 4)).toEqual([n(12, true), n(24, true)]);
    expect(paddingFor(presetEntries('eighths', 4), 4)).toEqual([]);
  });
});

describe('changing beats per measure', () => {
  it('keeps entries that fit and shortens a note crossing the new barline', () => {
    expect(fitEntries([n(24), n(24)], 3)).toEqual([n(24), n(12)]);
    expect(fitEntries([n(36), n(6), n(6)], 2)).toEqual([n(24)]);
    expect(fitEntries([n(12, true), n(18, true)], 2)).toEqual([n(12, true), n(12, true)]);
  });

  it('drops a triplet group that falls outside the shorter measure', () => {
    const entries = [...presetEntries('quarters', 3), t(4), t(4), t(4)];
    expect(fitEntries(entries, 3)).toEqual(presetEntries('quarters', 3));
  });

  it('leaves entries untouched when the measure grows (the rest is padded)', () => {
    const entries = presetEntries('gallop', 2);
    expect(fitEntries(entries, 4)).toEqual(entries);
    expect(paddingFor(entries, 4)).toEqual([n(24, true)]);
  });

  it('builds presets for any measure, finishing a partial cell with quarters', () => {
    expect(presetEntries('syncopated', 3)).toEqual([n(6), n(12), n(6), n(12)]);
    expect(isValidEntryList(presetEntries('shuffle', 5), 5)).toBe(true);
  });
});
