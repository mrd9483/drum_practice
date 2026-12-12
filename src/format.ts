import type { AppliedOffset } from './calibration';
import type { HitEvent, HitResult } from './engine';
import type { InputKind } from './input';

export const RESULT_LABEL: Record<HitResult, string> = {
  perfect: 'Perfect',
  early: 'Too fast',
  late: 'Too slow',
  extra: 'Extra',
};

const MINUS = '\u2212';

export function formatSignedMs(ms: number): string {
  const r = Math.round(ms);
  if (r === 0) return '0 ms';
  return `${r > 0 ? '+' : MINUS}${Math.abs(r)} ms`;
}

/** Human description of a single hit, e.g. "+18 ms late (too slow)". */
export function describeHit(e: HitEvent): string {
  const abs = Math.abs(Math.round(e.deviationMs));
  switch (e.result) {
    case 'perfect':
      return `Perfect (${formatSignedMs(e.deviationMs)})`;
    case 'early':
      return `${MINUS}${abs} ms early (too fast)`;
    case 'late':
      return `+${abs} ms late (too slow)`;
    case 'extra':
      return 'Extra hit (no note expected)';
  }
}

/** Duration as m:ss, rounding up to whole seconds (a countdown reads 0:00 only at the end). */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

const INPUT_NAME: Record<InputKind, string> = { keyboard: 'keyboard', midi: 'MIDI' };

/** An applied input offset, e.g. "keyboard −18 ms", or "none". */
export function formatAppliedOffset({ kind, offsetMs }: AppliedOffset): string {
  return Math.round(offsetMs) === 0 ? 'none' : `${INPUT_NAME[kind]} ${formatSignedMs(offsetMs)}`;
}

export function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}
