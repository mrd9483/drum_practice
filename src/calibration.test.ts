import { describe, expect, it } from 'vitest';
import { computeOffset, describeOffset, dominantKind, median, parseOffsets } from './calibration';
import { parseCountIn, parseVoice } from './prefs';

const hit = (deviationMs: number, result: 'perfect' | 'early' | 'late' | 'extra' = 'perfect') => ({
  result,
  deviationMs,
});

describe('median', () => {
  it('handles odd and even lengths without mutating the input', () => {
    const values = [5, -3, 1];
    expect(median(values)).toBe(1);
    expect(values).toEqual([5, -3, 1]);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('computeOffset', () => {
  it('takes the median of non-extra hits within ±150 ms as the lag', () => {
    const hits = [10, 12, 14, 11, 13, 9, 15, 12].map((d) => hit(d));
    hits.push(hit(140, 'late'), hit(400, 'late'), hit(-200, 'early'), hit(-90, 'extra'));
    // Used: the 8 values plus 140 → sorted median of 9 is 12.
    expect(computeOffset(hits)).toEqual({ ok: true, offsetMs: 12, used: 9 });
  });

  it('turns early playing into a negative offset', () => {
    const hits = [-50, -52, -54, -51, -53, -49, -55, -52].map((d) => hit(d));
    expect(computeOffset(hits)).toEqual({ ok: true, offsetMs: -52, used: 8 });
  });

  it('requires at least 8 usable hits', () => {
    const hits = [1, 2, 3, 4, 5, 6, 7].map((d) => hit(d));
    hits.push(hit(10, 'extra'), hit(151, 'late'));
    expect(computeOffset(hits)).toEqual({ ok: false, used: 7 });
  });
});

describe('dominantKind', () => {
  it('picks the most frequent input kind', () => {
    expect(dominantKind(['keyboard', 'midi', 'midi'])).toBe('midi');
    expect(dominantKind([])).toBeNull();
  });
});

describe('describeOffset', () => {
  it('words early, late and zero offsets', () => {
    expect(describeOffset(-12)).toBe('12 ms early');
    expect(describeOffset(7)).toBe('7 ms late');
    expect(describeOffset(0)).toBe('right on the beat');
  });
});

describe('stored preferences', () => {
  it('parses signed offsets, zeroing missing, malformed or out-of-range kinds', () => {
    expect(parseOffsets(null)).toEqual({ keyboard: 0, midi: 0 });
    expect(parseOffsets('not json')).toEqual({ keyboard: 0, midi: 0 });
    expect(parseOffsets('{"keyboard":12,"midi":"x"}')).toEqual({ keyboard: 12, midi: 0 });
    expect(parseOffsets('{"keyboard":-27,"midi":4}')).toEqual({ keyboard: -27, midi: 4 });
    expect(parseOffsets('{"keyboard":9999,"midi":-151}')).toEqual({ keyboard: 0, midi: 0 });
  });

  it('drops negative values from the legacy store, where they were old anticipation offsets', () => {
    expect(parseOffsets('{"keyboard":-27,"midi":4}', true)).toEqual({ keyboard: 0, midi: 4 });
  });

  it('falls back to defaults for unknown count-in and voice values', () => {
    expect(parseCountIn('4')).toBe(4);
    expect(parseCountIn('0')).toBe(0);
    expect(parseCountIn('3')).toBe(2);
    expect(parseCountIn(null)).toBe(2);
    expect(parseVoice('cowbell')).toBe('cowbell');
    expect(parseVoice('kazoo')).toBe('click');
  });
});
