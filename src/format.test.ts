import { describe, expect, it } from 'vitest';
import { describeHit } from './format';

const hit = (result: 'perfect' | 'early' | 'late' | 'extra', deviationMs: number) => ({
  time: 0,
  result,
  deviationMs,
  measure: 0,
  step: 0,
});

describe('describeHit', () => {
  it('labels early as too fast and late as too slow with signed ms', () => {
    expect(describeHit(hit('early', -42.4))).toBe('\u221242 ms early (too fast)');
    expect(describeHit(hit('late', 18.2))).toBe('+18 ms late (too slow)');
    expect(describeHit(hit('perfect', -3))).toBe('Perfect (\u22123 ms)');
    expect(describeHit(hit('extra', 12))).toBe('Extra hit (no note expected)');
  });
});
