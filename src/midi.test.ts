import { describe, expect, it } from 'vitest';
import { isNoteOn } from './midi';

describe('isNoteOn', () => {
  it('accepts note on with velocity on any channel', () => {
    expect(isNoteOn([0x99, 38, 100])).toBe(true);
    expect(isNoteOn([0x90, 36, 1])).toBe(true);
  });

  it('rejects zero-velocity note on, note off, CC and short messages', () => {
    expect(isNoteOn([0x99, 38, 0])).toBe(false);
    expect(isNoteOn([0x89, 38, 64])).toBe(false);
    expect(isNoteOn([0xb9, 4, 90])).toBe(false);
    expect(isNoteOn([0xf8])).toBe(false);
    expect(isNoteOn(null)).toBe(false);
  });
});
