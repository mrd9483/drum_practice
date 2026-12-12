import { describe, expect, it } from 'vitest';
import { defaultConfig, defaultSteps, parseStoredConfig, parseStoredPattern } from './config';
import { defaultEntries, presetEntries } from './notation/pattern';

const pat = (s: string): boolean[] => [...s].map((c) => c === 'x');

describe('parseStoredConfig', () => {
  it('falls back to quarter-note defaults for missing or corrupt data', () => {
    expect(parseStoredConfig(null)).toEqual(defaultConfig());
    expect(parseStoredConfig('{not json')).toEqual(defaultConfig());
    expect(defaultConfig().steps).toEqual(defaultSteps(4, 1));
  });

  it('round-trips a saved config and repairs a steps array of the wrong length', () => {
    const saved = { ...defaultConfig(), bpm: 120, beatsPerMeasure: 3, subdivision: 4, steps: pat('x-x-x-x-x-x-') };
    expect(parseStoredConfig(JSON.stringify(saved))).toEqual(saved);
    const broken = { ...saved, steps: [true, false] };
    expect(parseStoredConfig(JSON.stringify(broken)).steps).toEqual(defaultSteps(3, 4));
  });

  it('accepts the finer grids notation can produce but not arbitrary ones', () => {
    const mixed = { ...defaultConfig(), beatsPerMeasure: 1, subdivision: 12, steps: pat('x---x--x-x-x') };
    expect(parseStoredConfig(JSON.stringify(mixed))).toEqual(mixed);
    const odd = { ...defaultConfig(), beatsPerMeasure: 1, subdivision: 5, steps: pat('x-x-x') };
    expect(parseStoredConfig(JSON.stringify(odd)).subdivision).toBe(defaultConfig().subdivision);
  });
});

describe('parseStoredPattern', () => {
  const config = (beatsPerMeasure: number, subdivision: number, steps: string) => ({
    ...defaultConfig(),
    beatsPerMeasure,
    subdivision,
    steps: pat(steps),
  });

  it('defaults to four quarter notes on a fresh install', () => {
    expect(parseStoredPattern(null, defaultConfig())).toEqual(defaultEntries(4));
  });

  it('migrates an old on/off grid when no pattern is stored', () => {
    // Old 8th grid "x- xx": a quarter, then two 8ths.
    expect(parseStoredPattern(null, config(2, 2, 'x-xx'))).toEqual([
      { ticks: 12, rest: false },
      { ticks: 6, rest: false },
      { ticks: 6, rest: false },
    ]);
    // Old 16th grid: gallop beat, then "-x-x" (16th rest, 8th, 16th).
    expect(parseStoredPattern(null, config(2, 4, 'x-xx-x-x'))).toEqual([
      { ticks: 6, rest: false },
      { ticks: 3, rest: false },
      { ticks: 3, rest: false },
      { ticks: 3, rest: true },
      { ticks: 6, rest: false },
      { ticks: 3, rest: false },
    ]);
    // Old triplet grid: a triplet beat keeps its group, a downbeat-only beat becomes a quarter, an empty one a rest.
    expect(parseStoredPattern(null, config(3, 3, 'x-xx-----'))).toEqual([
      { ticks: 4, rest: false, tuplet: true },
      { ticks: 4, rest: true, tuplet: true },
      { ticks: 4, rest: false, tuplet: true },
      { ticks: 12, rest: false },
      { ticks: 12, rest: true },
    ]);
    // Corrupt or invalid stored data (an incomplete triplet group mid-measure) also falls back to the grid.
    const brokenGroup = JSON.stringify([{ ticks: 4, rest: false, tuplet: true }, { ticks: 12, rest: false }]);
    expect(parseStoredPattern(brokenGroup, config(1, 1, 'x'))).toEqual([{ ticks: 12, rest: false }]);
    expect(parseStoredPattern('[{', config(1, 1, 'x'))).toEqual([{ ticks: 12, rest: false }]);
  });

  it('prefers the stored pattern, fitted to the configured measure', () => {
    const gallop = JSON.stringify(presetEntries('gallop', 4));
    expect(parseStoredPattern(gallop, config(2, 1, 'xx'))).toEqual(presetEntries('gallop', 2));
  });
});
