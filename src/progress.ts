import { DRUMS, type Drum } from './analysis';
import type { HistoryEntry } from './history';

/**
 * Sessions shorter than this, or stopped early, don't count toward bests or the tempo
 * ladder: a perfect score over a handful of notes says little.
 */
export const MIN_NOTES_FOR_BESTS = 16;

/** Pattern + tempo, the unit progress is tracked in, e.g. "4× >8 8 @ 100 BPM". */
export const groupKey = (e: Pick<HistoryEntry, 'pattern' | 'bpm'>): string => `${e.pattern} @ ${e.bpm} BPM`;

export interface SessionGroup {
  key: string;
  pattern: string;
  bpm: number;
  sessions: number;
}

/** Every pattern + tempo combination played, most sessions first. */
export function sessionGroups(entries: readonly HistoryEntry[]): SessionGroup[] {
  const groups = new Map<string, SessionGroup>();
  for (const e of entries) {
    const key = groupKey(e);
    const g = groups.get(key) ?? { key, pattern: e.pattern, bpm: e.bpm, sessions: 0 };
    g.sessions++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.sessions - a.sessions || a.key.localeCompare(b.key));
}

const counts = (e: HistoryEntry): boolean => !e.endedEarly && e.totalExpected >= MIN_NOTES_FOR_BESTS;

export interface Best {
  value: number;
  date: string;
}

export interface GroupBests {
  key: string;
  pattern: string;
  bpm: number;
  /** Counted sessions (completed, at least MIN_NOTES_FOR_BESTS notes). */
  sessions: number;
  perfectPct: Best;
  /** Lowest mean |deviation|. */
  meanDeviationMs: Best;
  /** Highest evenness per drum; a drum is absent when no counted session scored it. */
  evenness: Partial<Record<Drum, Best>>;
  lastPlayed: string;
}

/** The better of two bests; on a tie the earlier one stands (when it was first reached). */
function pick(current: Best | null, value: number, date: string, better: (a: number, b: number) => boolean): Best {
  if (current === null || better(value, current.value) || (value === current.value && date < current.date)) {
    return { value, date };
  }
  return current;
}

/** Personal bests per pattern + tempo, most recently played first. */
export function personalBests(entries: readonly HistoryEntry[]): GroupBests[] {
  const byGroup = new Map<string, GroupBests>();
  const higher = (a: number, b: number): boolean => a > b;
  const lower = (a: number, b: number): boolean => a < b;
  for (const e of entries.filter(counts)) {
    const key = groupKey(e);
    const g = byGroup.get(key);
    byGroup.set(key, {
      key,
      pattern: e.pattern,
      bpm: e.bpm,
      sessions: (g?.sessions ?? 0) + 1,
      perfectPct: pick(g?.perfectPct ?? null, e.percent.perfect, e.date, higher),
      meanDeviationMs: pick(g?.meanDeviationMs ?? null, e.meanAbsDeviationMs, e.date, lower),
      evenness: Object.fromEntries(
        DRUMS.flatMap((drum) => {
          const now = e.evenness?.[drum];
          const best = g?.evenness[drum] ?? null;
          if (now === undefined) return best ? [[drum, best]] : [];
          return [[drum, pick(best, now, e.date, higher)]];
        }),
      ) as Partial<Record<Drum, Best>>,
      lastPlayed: g && g.lastPlayed > e.date ? g.lastPlayed : e.date,
    });
  }
  return [...byGroup.values()].sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed));
}

export interface LadderAttempt {
  bpm: number;
  perfectPct: number;
  date: string;
}

export interface LadderRow {
  pattern: string;
  /** Counted sessions of this pattern at any tempo. */
  sessions: number;
  /** Fastest tempo with at least the threshold perfect; null if never reached. */
  highest: LadderAttempt | null;
  /** Best attempt faster than `highest` (or at any tempo when it is null): the next rung. */
  next: LadderAttempt | null;
}

/** Highest tempo per pattern played with at least `thresholdPct` perfect, and the closest attempt above it. */
export function tempoLadder(entries: readonly HistoryEntry[], thresholdPct: number): LadderRow[] {
  const byPattern = new Map<string, HistoryEntry[]>();
  for (const e of entries.filter(counts)) byPattern.set(e.pattern, [...(byPattern.get(e.pattern) ?? []), e]);
  const attempt = (e: HistoryEntry): LadderAttempt => ({ bpm: e.bpm, perfectPct: e.percent.perfect, date: e.date });
  const rows = [...byPattern].map(([pattern, sessions]): LadderRow => {
    // Fastest qualifying tempo; within it, the earliest session (when the rung was reached).
    const qualifying = sessions
      .filter((e) => e.percent.perfect >= thresholdPct)
      .sort((a, b) => b.bpm - a.bpm || a.date.localeCompare(b.date));
    const highest = qualifying[0] ? attempt(qualifying[0]) : null;
    // Closest miss above it: best perfect %, then the higher tempo.
    const above = sessions
      .filter((e) => highest === null || e.bpm > highest.bpm)
      .sort((a, b) => b.percent.perfect - a.percent.perfect || b.bpm - a.bpm);
    return { pattern, sessions: sessions.length, highest, next: above[0] ? attempt(above[0]) : null };
  });
  return rows.sort((a, b) => (b.highest?.bpm ?? 0) - (a.highest?.bpm ?? 0) || a.pattern.localeCompare(b.pattern));
}
