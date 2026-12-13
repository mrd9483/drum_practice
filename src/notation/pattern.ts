/**
 * One-measure rhythm as an ordered list of note/rest entries, measured in ticks
 * (quarter note = 12 ticks, so 8th = 6, 16th = 3, 8th-triplet = 4, 16th-triplet = 2).
 *
 * Invariants of a valid entry list (see `canAppend`):
 * - every entry has a known duration;
 * - triplets come in groups of three equal triplet entries, starting on their group
 *   boundary (8th-triplets on a beat, 16th-triplets on an 8th); only the last group
 *   may still be incomplete while the user is entering it;
 * - the list never exceeds the measure. A shorter list is implicitly padded with rests.
 */
export interface NoteEntry {
  ticks: number;
  rest: boolean;
  tuplet?: true;
  /** Accented note (drawn with >); only ever set on notes, never on rests. */
  accent?: true;
}

export const TICKS_PER_BEAT = 12;

/** Step resolutions the engine can be fed, smallest first. */
export const STEP_SUBDIVISIONS: readonly number[] = [1, 2, 3, 4, 6, 12];

export type DurationId = 'w' | 'h' | 'q' | '8' | '16' | '8t' | '16t';

export const DURATIONS: Readonly<Record<DurationId, { ticks: number; tuplet: boolean }>> = {
  w: { ticks: 48, tuplet: false },
  h: { ticks: 24, tuplet: false },
  q: { ticks: 12, tuplet: false },
  '8': { ticks: 6, tuplet: false },
  '16': { ticks: 3, tuplet: false },
  '8t': { ticks: 4, tuplet: true },
  '16t': { ticks: 2, tuplet: true },
};

/** Plain note value code per tick length (VexFlow duration codes). */
const PLAIN: ReadonlyMap<number, string> = new Map([
  [48, 'w'],
  [24, 'h'],
  [12, 'q'],
  [6, '8'],
  [3, '16'],
]);
const DOTTED: ReadonlyMap<number, string> = new Map([
  [72, 'w'],
  [36, 'h'],
  [18, 'q'],
  [9, '8'],
]);
const TUPLET: ReadonlyMap<number, string> = new Map([
  [4, '8'],
  [2, '16'],
]);

/** Note value of an entry: base code ('w','h','q','8','16') and number of dots. */
export function glyphOf(e: NoteEntry): { code: string; dots: number } {
  const tupletCode = e.tuplet ? TUPLET.get(e.ticks) : undefined;
  if (tupletCode) return { code: tupletCode, dots: 0 };
  const plain = PLAIN.get(e.ticks);
  if (plain) return { code: plain, dots: 0 };
  const dotted = DOTTED.get(e.ticks);
  if (dotted) return { code: dotted, dots: 1 };
  throw new Error(`Unrepresentable entry of ${e.ticks} ticks`);
}

/** The entry a palette press produces, or null if that combination does not exist (e.g. dotted 16th). */
export function entryFor(id: DurationId, dotted: boolean, rest: boolean): NoteEntry | null {
  const d = DURATIONS[id];
  if (d.tuplet) return dotted ? null : { ticks: d.ticks, rest, tuplet: true };
  const ticks = dotted ? d.ticks * 1.5 : d.ticks;
  return dotted && !DOTTED.has(ticks) ? null : { ticks, rest };
}

interface Cursor {
  pos: number;
  /** Open (incomplete) triplet group: its unit tick length and entries so far. */
  group: { unit: number; filled: number } | null;
}

function advance(c: Cursor, e: NoteEntry): Cursor {
  if (!e.tuplet) return { pos: c.pos + e.ticks, group: null };
  const filled = (c.group?.filled ?? 0) + 1;
  return { pos: c.pos + e.ticks, group: filled === 3 ? null : { unit: e.ticks, filled } };
}

function cursorOf(entries: readonly NoteEntry[]): Cursor {
  return entries.reduce(advance, { pos: 0, group: null });
}

function fitsAt(c: Cursor, beats: number, e: NoteEntry): boolean {
  if (e.tuplet ? !TUPLET.has(e.ticks) : !PLAIN.has(e.ticks) && !DOTTED.has(e.ticks)) return false;
  if (c.group) return e.tuplet === true && e.ticks === c.group.unit;
  if (!e.tuplet) return c.pos + e.ticks <= beats * TICKS_PER_BEAT;
  const span = e.ticks * 3;
  return c.pos % span === 0 && c.pos + span <= beats * TICKS_PER_BEAT;
}

/** Whether `entry` may follow `entries` in a measure of `beats` quarter beats. */
export function canAppend(entries: readonly NoteEntry[], beats: number, entry: NoteEntry): boolean {
  return fitsAt(cursorOf(entries), beats, entry);
}

/** Whether every entry may follow its predecessors (an open last triplet group is allowed). */
export function isValidEntryList(entries: readonly NoteEntry[], beats: number): boolean {
  let c: Cursor = { pos: 0, group: null };
  for (const e of entries) {
    if (!fitsAt(c, beats, e)) return false;
    c = advance(c, e);
  }
  return true;
}

/**
 * Rests that complete the measure after `entries`: first the rest of an open triplet
 * group, then plain rests up to the next beat, then whole-beat rests (a whole rest for
 * an empty 4/4 measure, half rests on even beat pairs in even meters).
 */
export function paddingFor(entries: readonly NoteEntry[], beats: number): NoteEntry[] {
  const out: NoteEntry[] = [];
  let { pos, group } = cursorOf(entries);
  if (group) {
    for (let i = group.filled; i < 3; i++) out.push({ ticks: group.unit, rest: true, tuplet: true });
    pos += (3 - group.filled) * group.unit;
  }
  const end = beats * TICKS_PER_BEAT;
  if (pos === 0 && beats === 4) return [{ ticks: 48, rest: true }];
  while (pos < end) {
    let ticks: number;
    if (pos % TICKS_PER_BEAT !== 0) {
      const toBeat = TICKS_PER_BEAT - (pos % TICKS_PER_BEAT);
      ticks = pos % 6 === 0 && toBeat >= 6 ? 6 : 3;
    } else {
      ticks = beats % 2 === 0 && pos % 24 === 0 && end - pos >= 24 ? 24 : 12;
    }
    out.push({ ticks, rest: true });
    pos += ticks;
  }
  return out;
}

/** Longest single plain or dotted value of at most `ticks` (always ≥ 3 here). */
function longestUpTo(ticks: number): number {
  let best = 0;
  for (const t of [...PLAIN.keys(), ...DOTTED.keys()]) if (t <= ticks && t > best) best = t;
  return best;
}

/**
 * Adapts entries to a new measure length: entries that fit are kept, a plain entry that
 * crosses the new barline is shortened to the longest value that still fits, and
 * everything after it is dropped (the remainder is implicitly padded with rests).
 */
export function fitEntries(entries: readonly NoteEntry[], beats: number): NoteEntry[] {
  const end = beats * TICKS_PER_BEAT;
  const out: NoteEntry[] = [];
  let pos = 0;
  for (const e of entries) {
    if (pos + e.ticks <= end) {
      out.push(e);
      pos += e.ticks;
      continue;
    }
    // Triplet groups never cross a beat line, so only plain entries can straddle.
    const room = end - pos;
    if (!e.tuplet && room >= 3) out.push({ ...e, ticks: longestUpTo(room) });
    break;
  }
  return out;
}

/**
 * Step grid for the engine: the smallest subdivision in STEP_SUBDIVISIONS that puts every
 * note onset exactly on a step, plus which of those steps are accented. An all-rest
 * measure yields quarter steps, all off.
 */
export function toSteps(
  entries: readonly NoteEntry[],
  beats: number,
): { subdivision: number; steps: boolean[]; accents: boolean[] } {
  const { subdivision, steps, accents } = toKitSteps({ snare: entries, hihat: [], kick: [] }, beats);
  return { subdivision, steps, accents };
}

/** Note onsets (ticks from the barline) within the measure, with their accents. */
function onsetsOf(entries: readonly NoteEntry[], beats: number): Array<{ pos: number; accent: boolean }> {
  const end = beats * TICKS_PER_BEAT;
  const onsets: Array<{ pos: number; accent: boolean }> = [];
  let pos = 0;
  for (const e of entries) {
    if (!e.rest && pos < end) onsets.push({ pos, accent: e.accent === true });
    pos += e.ticks;
  }
  return onsets;
}

/** The notated lines of a drum pattern: snare (the main line, with accents), hi-hat and kick. */
export interface KitLines {
  snare: readonly NoteEntry[];
  hihat: readonly NoteEntry[];
  kick: readonly NoteEntry[];
}

/**
 * Like toSteps for every line on one shared grid: the smallest subdivision that fits the
 * onsets of all lines. `steps`/`accents` are the snare line's; hi-hat and kick accents are not used.
 */
export function toKitSteps(
  lines: KitLines,
  beats: number,
): { subdivision: number; steps: boolean[]; accents: boolean[]; hihatSteps: boolean[]; kickSteps: boolean[] } {
  const snare = onsetsOf(lines.snare, beats);
  const hihat = onsetsOf(lines.hihat, beats);
  const kick = onsetsOf(lines.kick, beats);
  const all = [...snare, ...hihat, ...kick];
  const subdivision =
    STEP_SUBDIVISIONS.find((s) => all.every((o) => o.pos % (TICKS_PER_BEAT / s) === 0)) ?? TICKS_PER_BEAT;
  const unit = TICKS_PER_BEAT / subdivision;
  const grid = (onsets: ReadonlyArray<{ pos: number }>): boolean[] => {
    const out = new Array<boolean>(beats * subdivision).fill(false);
    for (const o of onsets) out[o.pos / unit] = true;
    return out;
  };
  const accents = new Array<boolean>(beats * subdivision).fill(false);
  for (const o of snare) accents[o.pos / unit] = o.accent;
  return { subdivision, steps: grid(snare), accents, hihatSteps: grid(hihat), kickSteps: grid(kick) };
}

/** Rests filling [from, to), largest aligned plain value first. */
function restsBetween(from: number, to: number): NoteEntry[] {
  const out: NoteEntry[] = [];
  for (let pos = from; pos < to; ) {
    const ticks = [12, 6, 3].find((d) => pos % d === 0 && pos + d <= to) as number;
    out.push({ ticks, rest: true });
    pos += ticks;
  }
  return out;
}

/** Plain notation for onsets (multiples of 3) within a segment of `len` ticks starting on an 8th. */
function plainSegment(onsets: readonly number[], len: number): NoteEntry[] {
  const sorted = [...new Set(onsets)].sort((a, b) => a - b);
  const out = restsBetween(0, sorted[0] ?? len);
  sorted.forEach((o, i) => out.push({ ticks: (sorted[i + 1] ?? len) - o, rest: false }));
  return out;
}

function tripletGroup(onsets: readonly number[], unit: number): NoteEntry[] {
  return [0, unit, 2 * unit].map((o) => ({ ticks: unit, rest: !onsets.includes(o), tuplet: true as const }));
}

/**
 * Converts a step grid (subdivision dividing 12) back into notation, beat by beat:
 * plain 8th/16th values where they suffice, else an 8th-triplet group, else per 8th
 * either plain values or a 16th-triplet group. Used to migrate the old on/off grid.
 */
export function fromSteps(steps: readonly boolean[], subdivision: number): NoteEntry[] {
  const unit = TICKS_PER_BEAT / subdivision;
  const beats = Math.floor(steps.length / subdivision);
  const out: NoteEntry[] = [];
  for (let b = 0; b < beats; b++) {
    const offs: number[] = [];
    for (let s = 0; s < subdivision; s++) if (steps[b * subdivision + s]) offs.push(s * unit);
    if (offs.every((o) => o % 3 === 0)) out.push(...plainSegment(offs, 12));
    else if (offs.every((o) => o % 4 === 0)) out.push(...tripletGroup(offs, 4));
    else {
      for (const half of [0, 6]) {
        const h = offs.filter((o) => o >= half && o < half + 6).map((o) => o - half);
        if (h.every((o) => o % 3 === 0)) out.push(...plainSegment(h, 6));
        else if (h.every((o) => o % 2 === 0)) out.push(...tripletGroup(h, 2));
        else out.push(...plainSegment(h.map((o) => o - (o % 3)), 6));
      }
    }
  }
  return out;
}

/** Validates stored data as an entry list; null if malformed. */
export function parseEntries(data: unknown): NoteEntry[] | null {
  if (!Array.isArray(data)) return null;
  const out: NoteEntry[] = [];
  for (const d of data) {
    if (typeof d !== 'object' || d === null) return null;
    const { ticks, rest, tuplet, accent } = d as Record<string, unknown>;
    if (typeof ticks !== 'number' || typeof rest !== 'boolean') return null;
    if (tuplet !== undefined && tuplet !== true) return null;
    if (accent !== undefined && accent !== true) return null;
    const e: NoteEntry = tuplet ? { ticks, rest, tuplet: true } : { ticks, rest };
    if (accent && !rest) e.accent = true;
    out.push(e);
  }
  return out;
}

const n = (ticks: number, rest = false): NoteEntry => ({ ticks, rest });
const t = (ticks: number, rest = false): NoteEntry => ({ ticks, rest, tuplet: true });
const a = (ticks: number): NoteEntry => ({ ticks, rest: false, accent: true });

/** Repeats `cell` across the measure, finishing any leftover beats with quarter notes. */
function repeatCell(cell: readonly NoteEntry[], beats: number): NoteEntry[] {
  const cellTicks = cell.reduce((s, e) => s + e.ticks, 0);
  const out: NoteEntry[] = [];
  for (let k = 0; (k + 1) * cellTicks <= beats * TICKS_PER_BEAT; k++) out.push(...cell);
  while (canAppend(out, beats, n(12))) out.push(n(12));
  return out;
}

export const PRESETS: ReadonlyArray<{ id: string; label: string; cell: readonly NoteEntry[] }> = [
  { id: 'quarters', label: 'Quarter notes', cell: [n(12)] },
  { id: 'eighths', label: '8th notes', cell: [n(6), n(6)] },
  { id: 'sixteenths', label: '16th notes', cell: [n(3), n(3), n(3), n(3)] },
  { id: 'triplets', label: '8th triplets', cell: [t(4), t(4), t(4)] },
  { id: 'gallop', label: 'Gallop (8th + two 16ths)', cell: [n(6), n(3), n(3)] },
  { id: 'shuffle', label: 'Shuffle (triplet, middle rest)', cell: [t(4), t(4, true), t(4)] },
  { id: 'syncopated', label: 'Syncopated 8ths (8 q 8)', cell: [n(6), n(12), n(6)] },
  { id: 'dotted', label: 'Dotted 8th + 16th', cell: [n(9), n(3)] },
  { id: 'accented-eighths', label: '8ths, accent on the beat', cell: [a(6), n(6)] },
  { id: 'accented-sixteenths', label: '16ths, accent on the beat', cell: [a(3), n(3), n(3), n(3)] },
];

export function presetEntries(id: string, beats: number): NoteEntry[] {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`Unknown preset ${id}`);
  return repeatCell(preset.cell, beats);
}

export const defaultEntries = (beats: number): NoteEntry[] => presetEntries('quarters', beats);

/** Short text token: '>' for an accent, value code, '.' per dot, 'r' for rests, e.g. "8.", "qr", ">16". */
export function entryToken(e: NoteEntry): string {
  const { code, dots } = glyphOf(e);
  return (e.accent ? '>' : '') + code + '.'.repeat(dots) + (e.rest ? 'r' : '');
}
