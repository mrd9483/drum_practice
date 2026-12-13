import {
  Articulation,
  Beam,
  Dot,
  Formatter,
  Fraction,
  Modifier,
  Renderer,
  Stave,
  StaveNote,
  Stem,
  Tuplet,
  Voice,
} from 'vexflow/bravura';
import { el } from '../ui/dom';
import { TICKS_PER_BEAT, fromSteps, glyphOf, paddingFor, type NoteEntry } from './pattern';

const HEIGHT = 150;

/** Drum sounded by a notehead: hi-hat (x on the top space), snare (c5) or kick (f4). */
export type Head = 'hihat' | 'snare' | 'kick';

const HEAD_KEY: Record<Head, string> = { hihat: 'g/5/x2', snare: 'c/5', kick: 'f/4' };

/** One drawn note or rest: its value, the drums it sounds (none for a rest), and whether it is implicit padding. */
export interface StaffItem {
  entry: NoteEntry;
  heads: Head[];
  padded: boolean;
}

/**
 * Staff items of one line as entered, completed with padding rests (drawn grey), each note
 * sounding `head`; accents only on the snare.
 */
export function lineStaffItems(entries: readonly NoteEntry[], beats: number, head: Head): StaffItem[] {
  return [...entries, ...paddingFor(entries, beats)].map((entry, i) => ({
    entry: head === 'snare' || !entry.accent ? entry : { ...entry, accent: undefined },
    heads: entry.rest ? [] : [head],
    padded: i >= entries.length,
  }));
}

/** Step grids of the hands lines (see toKitSteps). */
export interface HandsGrid {
  subdivision: number;
  steps: readonly boolean[];
  accents: readonly boolean[];
  hihatSteps: readonly boolean[];
}

/** The hands item at `tick` with `entry`'s value: hi-hat and/or snare heads (snare accent kept), else a rest. */
export function handsItemAt(grid: HandsGrid, tick: number, entry: NoteEntry): StaffItem {
  const step = tick / (TICKS_PER_BEAT / grid.subdivision);
  const { steps, accents, hihatSteps } = grid;
  if (!Number.isInteger(step) || !(steps[step] || hihatSteps[step])) return { entry: { ...entry, rest: true }, heads: [], padded: false };
  const heads: Head[] = [...(hihatSteps[step] ? (['hihat'] as const) : []), ...(steps[step] ? (['snare'] as const) : [])];
  return { entry: accents[step] ? { ...entry, rest: false, accent: true } : { ...entry, rest: false }, heads, padded: false };
}

/** Hi-hat and snare as one stems-up voice, as drum music writes them, re-notated from the onsets of either line. */
export function mergedHandsItems(grid: HandsGrid): StaffItem[] {
  let pos = 0;
  return fromSteps(
    grid.steps.map((on, i) => on || grid.hihatSteps[i]),
    grid.subdivision,
  ).map((e) => {
    const item = handsItemAt(grid, pos, e);
    pos += e.ticks;
    return item;
  });
}

/** Which drawn voice clicks are resolved against: hands (stems up) or feet (kick, stems down). */
export type StaffVoice = 'up' | 'down';

interface Drawn {
  groups: Element[];
  /** Start tick of each item, and of the barline after the last. */
  starts: number[];
  /** Right click boundary (SVG x) of each item; the last is Infinity. */
  bounds: number[];
}

/**
 * One percussion stave: the hands voice (hi-hat x heads and snare, stems up) and optionally
 * the kick voice (stems down). A click reports the start tick of the nearest item of the
 * voice being edited; `highlight` marks the items sounding at a tick.
 */
export class StaffView {
  readonly element = el('div', { class: 'notation', role: 'img' });
  private drawn: Partial<Record<StaffVoice, Drawn>> = {};
  private clickVoice: StaffVoice = 'up';
  private firstX = 0;
  private width = 0;
  private highlighted: Record<StaffVoice, number | null> = { up: null, down: null };
  private disabled = false;
  private last: Parameters<StaffView['render']> | null = null;

  constructor(private readonly onClickTick: (tick: number) => void) {
    this.element.addEventListener('click', (ev) => {
      const svg = this.element.querySelector('svg');
      const line = this.drawn[this.clickVoice];
      if (this.disabled || !svg || !line) return;
      const rect = svg.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) * this.width) / rect.width;
      if (x < this.firstX) return;
      this.onClickTick(line.starts[line.bounds.findIndex((b) => x < b)]);
    });
    // Glyph metrics are only exact once the bundled music font has loaded.
    void document.fonts.ready.then(() => {
      if (this.last) this.render(...this.last);
    });
  }

  render(up: readonly StaffItem[], down: readonly StaffItem[] | null, beats: number, clickVoice: StaffVoice = 'up'): void {
    this.last = [up, down, beats, clickVoice];
    this.clickVoice = down ? clickVoice : 'up';
    this.element.replaceChildren();
    this.element.setAttribute(
      'aria-label',
      `Pattern in ${beats}/4${down ? ' with a kick line' : ''}, ${up.length + (down?.length ?? 0)} notes and rests`,
    );
    const width = 120 + Math.max(Math.max(up.length, down?.length ?? 0) * 34, beats * 56);
    const renderer = new Renderer(this.element as HTMLDivElement, Renderer.Backends.SVG);
    renderer.resize(width, HEIGHT);
    const ctx = renderer.getContext();
    const stave = new Stave(4, 30, width - 8);
    stave.addClef('percussion').addTimeSignature(`${beats}/4`);
    stave.setContext(ctx).draw();

    const build = (items: readonly StaffItem[], voice: StaffVoice) => {
      const isUp = voice === 'up';
      const notes = items.map(({ entry: e, heads, padded }) => {
        const { code, dots } = glyphOf(e);
        // Two voices: hands rests sit high and kick rests low, clear of each other.
        const restKey = down ? (isUp ? 'e/5' : 'd/4') : 'b/4';
        const note = new StaveNote({
          keys: e.rest ? [restKey] : heads.map((h) => HEAD_KEY[h]),
          duration: code + (e.rest ? 'r' : ''),
          dots,
          clef: 'percussion',
          stemDirection: isUp ? Stem.UP : Stem.DOWN,
          alignCenter: !down && e.rest && e.ticks === beats * 12,
        });
        if (dots) Dot.buildAndAttach([note], { all: true });
        if (e.accent && isUp) note.addModifier(new Articulation('a>').setPosition(Modifier.Position.ABOVE));
        note.addClass(isUp ? 'hands' : 'kick');
        if (padded) note.addClass('padded');
        return note;
      });
      // Tuplets first: they scale the notes' ticks, which beaming by beat relies on.
      const tuplets: Tuplet[] = [];
      for (let i = 0; i < items.length; i++) {
        if (!items[i].entry.tuplet) continue;
        tuplets.push(
          new Tuplet(notes.slice(i, i + 3), {
            numNotes: 3,
            notesOccupied: 2,
            bracketed: true,
            location: isUp ? Tuplet.LOCATION_TOP : Tuplet.LOCATION_BOTTOM,
          }),
        );
        i += 2;
      }
      const beams = Beam.generateBeams(notes, {
        groups: [new Fraction(1, 4)],
        stemDirection: isUp ? Stem.UP : Stem.DOWN,
        beamRests: true,
        beamMiddleOnly: true,
      });
      const vfVoice = new Voice({ numBeats: beats, beatValue: 4 }).setMode(Voice.Mode.SOFT).addTickables(notes);
      return { voice, items, notes, tuplets, beams, vfVoice };
    };

    const built = [build(up, 'up'), ...(down ? [build(down, 'down')] : [])];
    const voices = built.map((b) => b.vfVoice);
    new Formatter().joinVoices(voices).formatToStave(voices, stave);
    for (const v of voices) v.draw(ctx, stave);
    for (const b of built) {
      for (const beam of b.beams) beam.setContext(ctx).draw();
      for (const t of b.tuplets) t.setContext(ctx).draw();
    }

    // Scale with the container instead of VexFlow's fixed pixel size.
    const svg = this.element.querySelector('svg') as SVGSVGElement;
    svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    svg.removeAttribute('style');
    this.element.removeAttribute('style');
    this.element.style.maxWidth = `${width}px`;

    this.width = width;
    this.firstX = stave.getNoteStartX();
    this.drawn = {};
    for (const { voice, items, notes } of built) {
      const centers = notes.map((n) => n.getAbsoluteX() + 6);
      const starts = [0];
      for (const it of items) starts.push(starts[starts.length - 1] + it.entry.ticks);
      this.drawn[voice] = {
        groups: notes.map((n) => n.getSVGElement() as Element),
        starts,
        bounds: centers.map((c, i) => (i + 1 < centers.length ? (c + centers[i + 1]) / 2 : Infinity)),
      };
    }
    this.highlighted = { up: null, down: null };
  }

  /** Marks the item of each voice sounding at `tick` (or none); only touches the DOM on change. */
  highlight(tick: number | null): void {
    for (const voice of ['up', 'down'] as const) {
      const line = this.drawn[voice];
      const index = tick === null || !line ? null : line.starts.findIndex((s, i) => tick >= s && tick < line.starts[i + 1]);
      const next = index === -1 ? null : index;
      const prev = this.highlighted[voice];
      if (next === prev) continue;
      if (prev !== null) line?.groups[prev]?.classList.remove('playhead');
      if (next !== null) line?.groups[next]?.classList.add('playhead');
      this.highlighted[voice] = next;
    }
  }

  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    this.element.classList.toggle('disabled', disabled);
  }
}
