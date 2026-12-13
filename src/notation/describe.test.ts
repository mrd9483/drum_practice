import { describe, expect, it } from 'vitest';
import { configPattern } from '../history';
import { describePattern, parsePattern } from './describe';
import { PRESETS, presetEntries, toKitSteps, toSteps, type NoteEntry } from './pattern';

const q: NoteEntry = { ticks: 12, rest: false };
const qr: NoteEntry = { ticks: 12, rest: true };
const e8: NoteEntry = { ticks: 6, rest: false };
const e8r: NoteEntry = { ticks: 6, rest: true };
const s16: NoteEntry = { ticks: 3, rest: false };

/** The saved text of a pattern (as sessions store it), described. */
function words(lines: { snare?: NoteEntry[]; hihat?: NoteEntry[]; kick?: NoteEntry[] }, beats = 4): string[] {
  const grid = toKitSteps({ snare: lines.snare ?? [], hihat: lines.hihat ?? [], kick: lines.kick ?? [] }, beats);
  return describePattern(
    configPattern({
      ...grid,
      hihatSteps: grid.hihatSteps.some(Boolean) ? grid.hihatSteps : undefined,
      kickSteps: grid.kickSteps.some(Boolean) ? grid.kickSteps : undefined,
    }),
  );
}

describe('describePattern', () => {
  it('describes a rock beat the way drummers say it, in kit order', () => {
    expect(words({ hihat: Array(8).fill(e8), snare: [qr, q, qr, q], kick: [q, qr, q, qr] })).toEqual([
      'Hi-hat 8ths',
      'Snare 2, 4',
      'Kick 1, 3',
    ]);
  });

  it('names snare-only presets, with their accents', () => {
    expect(words({ snare: presetEntries('gallop', 4) })).toEqual(['Gallop']);
    expect(words({ snare: presetEntries('shuffle', 4) })).toEqual(['Shuffle']);
    expect(words({ snare: presetEntries('triplets', 4) })).toEqual(['8th triplets']);
    expect(words({ snare: presetEntries('accented-sixteenths', 4) })).toEqual(['16ths, accent on the beat']);
    expect(words({ snare: presetEntries('quarters', 3) }, 3)).toEqual(['Quarters']);
  });

  it('counts out sparse lines, off-beats and accents included', () => {
    expect(words({ kick: [q, qr, e8r, e8, q] })).toEqual(['Kick 1, 3&, 4']);
    expect(words({ snare: [{ ...q, accent: true }, q, qr, qr] })).toEqual(['1, 2, accent on 1']);
    expect(words({ snare: [{ ticks: 4, rest: false, tuplet: true }, { ticks: 4, rest: true, tuplet: true }, { ticks: 4, rest: false, tuplet: true }] })).toEqual([
      '1, 1let',
    ]);
  });

  it('falls back to the grid and note count for busy custom rhythms', () => {
    expect(words({ snare: [e8, s16, s16, q, s16, s16, s16, s16, e8, s16, s16] })).toEqual(['Custom, 16ths (11 notes)']);
  });

  it('reads back the exact grid of every preset and kit groove configPattern writes', () => {
    const kick = (beats: number): NoteEntry[] => Array.from({ length: beats }, (_, i) => (i % 2 ? qr : q));
    const cases = PRESETS.flatMap((p) =>
      [2, 3, 4, 5, 7].flatMap((beats) => [
        { snare: presetEntries(p.id, beats), hihat: [], kick: [], beats },
        // As a hi-hat line over a kick, the snare left empty.
        { snare: [], hihat: presetEntries(p.id, beats), kick: kick(beats), beats },
      ]),
    );
    for (const { beats, ...lines } of cases) {
      const grid = toKitSteps(lines, beats);
      const config = {
        ...grid,
        accents: grid.accents.some(Boolean) ? grid.accents : undefined,
        hihatSteps: grid.hihatSteps.some(Boolean) ? grid.hihatSteps : undefined,
        kickSteps: grid.kickSteps.some(Boolean) ? grid.kickSteps : undefined,
      };
      const parsed = parsePattern(configPattern(config));
      expect(parsed?.beats).toBe(beats);
      const back = toKitSteps(parsed?.lines ?? { snare: [], hihat: [], kick: [] }, beats);
      expect(back).toEqual(grid);
    }
  });

  it('reads back what configPattern writes, and leaves unreadable text as is', () => {
    const lines = { snare: presetEntries('dotted', 4), hihat: [], kick: [q, qr, q, qr] };
    const grid = toKitSteps(lines, 4);
    const text = configPattern({ ...grid, hihatSteps: undefined });
    const parsed = parsePattern(text);
    expect(parsed?.beats).toBe(4);
    expect(toSteps(parsed?.lines.snare ?? [], 4).steps).toEqual(toSteps(lines.snare, 4).steps);
    expect(describePattern('not a pattern')).toEqual(['not a pattern']);
    // Lines of different lengths can't be one measure.
    expect(parsePattern('4× q | kick 3× q')).toBeNull();
  });
});
