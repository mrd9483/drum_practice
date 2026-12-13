import { DRUM_NAME, DRUMS } from '../analysis';
import { PRESETS, STEP_SUBDIVISIONS, TICKS_PER_BEAT, presetEntries, type KitLines, type NoteEntry } from './pattern';

/**
 * Reading back the pattern text sessions are saved with (`configPattern` in history.ts, e.g.
 * "2× qr q | hi-hat 4× 8 8 | kick 2× q qr"), and describing it in plain words the way
 * drummers say it: "Hi-hat 8ths · Snare 2, 4 · Kick 1, 3".
 */

const PLAIN_TICKS: Readonly<Record<string, number>> = { w: 48, h: 24, q: 12, '8': 6, '16': 3 };
const TRIPLET_TICKS: Readonly<Record<string, number>> = { '8': 4, '16': 2 };
const TOKEN = /^(>?)(w|h|q|8|16)(\.?)(r?)$/;

function parseToken(token: string, tuplet: boolean): NoteEntry | null {
  const m = TOKEN.exec(token);
  if (!m) return null;
  const [, accent, code, dot, rest] = m;
  if (tuplet && (dot || TRIPLET_TICKS[code] === undefined)) return null;
  const ticks = tuplet ? TRIPLET_TICKS[code] : PLAIN_TICKS[code] * (dot ? 1.5 : 1);
  const e: NoteEntry = tuplet ? { ticks, rest: rest === 'r', tuplet: true } : { ticks, rest: rest === 'r' };
  if (accent && !e.rest) e.accent = true;
  return e;
}

/** One line's entries from its text ("4× >8 16 16", "3[8 8r 8] q"); null if malformed. */
function parseLine(text: string): NoteEntry[] | null {
  const repeat = /^(\d+)× (.+)$/.exec(text);
  const cell: NoteEntry[] = [];
  for (const part of (repeat ? repeat[2] : text).match(/3\[[^\]]*\]|\S+/g) ?? []) {
    const triplet = part.startsWith('3[');
    const tokens = triplet ? part.slice(2, -1).split(' ') : [part];
    if (triplet && tokens.length !== 3) return null;
    for (const token of tokens) {
      const e = parseToken(token, triplet);
      if (!e) return null;
      cell.push(e);
    }
  }
  if (cell.length === 0) return null;
  return Array.from({ length: repeat ? Number(repeat[1]) : 1 }, () => cell).flat();
}

/** A saved pattern read back: its lines and measure length; null if the text is malformed. */
export function parsePattern(text: string): { lines: KitLines; beats: number } | null {
  const lines: { snare: NoteEntry[]; hihat: NoteEntry[]; kick: NoteEntry[] } = { snare: [], hihat: [], kick: [] };
  let measure: number | null = null;
  for (const part of text.split(' | ')) {
    const drum = part.startsWith('hi-hat ') ? 'hihat' : part.startsWith('kick ') ? 'kick' : 'snare';
    const entries = parseLine(drum === 'snare' ? part : part.slice(part.indexOf(' ') + 1));
    if (!entries) return null;
    const ticks = entries.reduce((s, e) => s + e.ticks, 0);
    if (ticks % TICKS_PER_BEAT !== 0 || (measure !== null && ticks !== measure)) return null;
    measure = ticks;
    lines[drum] = entries;
  }
  return measure ? { lines, beats: measure / TICKS_PER_BEAT } : null;
}

interface Onset {
  pos: number;
  accent: boolean;
}

function onsetsOf(entries: readonly NoteEntry[]): Onset[] {
  const out: Onset[] = [];
  let pos = 0;
  for (const e of entries) {
    if (!e.rest) out.push({ pos, accent: e.accent === true });
    pos += e.ticks;
  }
  return out;
}

const samePositions = (a: readonly Onset[], b: readonly Onset[]): boolean =>
  a.length === b.length && a.every((o, i) => o.pos === b[i].pos);

/**
 * Notes on every multiple of these tick lengths. Sparser lines are counted out instead: a
 * kick on every half note reads "1, 3".
 */
const EVERY: ReadonlyArray<[number, string]> = [
  [12, 'quarters'],
  [6, '8ths'],
  [4, '8th triplets'],
  [3, '16ths'],
  [2, '16th triplets'],
];
/** Name of the grid a line needs, by steps per beat. */
const GRID_NAME: Readonly<Record<number, string>> = {
  1: 'quarters',
  2: '8ths',
  3: '8th triplets',
  4: '16ths',
  6: '16th triplets',
  12: 'mixed values',
};
/** Presets that aren't simply notes on every 8th / 16th / triplet: "gallop", "shuffle", … */
const NAMED = PRESETS.filter((p) => new Set(p.cell.map((e) => e.ticks)).size > 1 || p.cell.some((e) => e.rest));
/** Lines with more notes than this are too busy to count out. */
const MAX_COUNTED = 6;

/** Counting name of a position: "3", "2&", "1e", "4a", "1trip", "1let"; null off those. */
function countOf(pos: number): string | null {
  const beat = Math.floor(pos / TICKS_PER_BEAT) + 1;
  const syllable = ({ 0: '', 6: '&', 3: 'e', 9: 'a', 4: 'trip', 8: 'let' } as Record<number, string>)[pos % TICKS_PER_BEAT];
  return syllable === undefined ? null : `${beat}${syllable}`;
}

/** ", accent on the beat", ", accents on 1, 3", ", with accents", or "". */
function accentNote(onsets: readonly Onset[], beats: number): string {
  const accented = onsets.filter((o) => o.accent);
  if (accented.length === 0) return '';
  if (accented.length === beats && accented.every((o) => o.pos % TICKS_PER_BEAT === 0)) return ', accent on the beat';
  const counts = accented.map((o) => countOf(o.pos));
  if (accented.length <= 4 && counts.every((c) => c !== null)) {
    return `, accent${accented.length === 1 ? '' : 's'} on ${counts.join(', ')}`;
  }
  return ', with accents';
}

/** One line in words: "8ths", "gallop", "2, 4", "custom, 16ths (11 notes)"; null when empty. */
function describeLine(entries: readonly NoteEntry[], beats: number): string | null {
  const onsets = onsetsOf(entries);
  if (onsets.length === 0) return null;
  const end = beats * TICKS_PER_BEAT;
  const accents = accentNote(onsets, beats);
  for (const [unit, name] of EVERY) {
    if (end % unit === 0 && onsets.length === end / unit && onsets.every((o, i) => o.pos === i * unit)) return name + accents;
  }
  for (const preset of NAMED) {
    if (samePositions(onsets, onsetsOf(presetEntries(preset.id, beats)))) {
      const name = preset.label.replace(/ \(.*\)$/, '');
      return name.charAt(0).toLowerCase() + name.slice(1) + accents;
    }
  }
  const counts = onsets.map((o) => countOf(o.pos));
  if (onsets.length <= MAX_COUNTED && counts.every((c) => c !== null)) return counts.join(', ') + accents;
  const grid = STEP_SUBDIVISIONS.find((s) => onsets.every((o) => o.pos % (TICKS_PER_BEAT / s) === 0)) ?? TICKS_PER_BEAT;
  return `custom, ${GRID_NAME[grid]} (${onsets.length} notes${accents ? ', with accents' : ''})`;
}

/**
 * A saved pattern in plain words, one line per drum in kit order ("Hi-hat 8ths", "Snare 2, 4",
 * "Kick 1, 3"); a snare-only pattern is just its description ("Gallop"). Text that can't be
 * read back is returned as is.
 */
export function describePattern(text: string): string[] {
  const parsed = parsePattern(text);
  if (!parsed) return [text];
  const { lines, beats } = parsed;
  const described = DRUMS.flatMap((drum) => {
    const words = describeLine(lines[drum], beats);
    return words === null ? [] : [{ drum, words }];
  });
  if (described.length === 0) return ['Rests only'];
  if (described.length === 1 && described[0].drum === 'snare') {
    const { words } = described[0];
    return [words.charAt(0).toUpperCase() + words.slice(1)];
  }
  return described.map(({ drum, words }) => `${DRUM_NAME[drum]} ${words}`);
}
