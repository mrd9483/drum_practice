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
import { glyphOf, type NoteEntry } from './pattern';

const HEIGHT = 150;

/**
 * One percussion stave showing a measure of entries on the snare line. Clicks report the
 * index of the nearest note/rest; `highlight` marks one note with a CSS class.
 */
export class StaffView {
  readonly element = el('div', { class: 'notation', role: 'img' });
  private groups: Element[] = [];
  /** Right click boundary (SVG x) of each item; the last is Infinity. */
  private bounds: number[] = [];
  private firstX = 0;
  private width = 0;
  private highlighted: number | null = null;
  private disabled = false;
  private last: Parameters<StaffView['render']> | null = null;

  constructor(private readonly onItemClick: (index: number) => void) {
    this.element.addEventListener('click', (ev) => {
      const svg = this.element.querySelector('svg');
      if (this.disabled || !svg) return;
      const rect = svg.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) * this.width) / rect.width;
      if (x < this.firstX) return;
      this.onItemClick(this.bounds.findIndex((b) => x < b));
    });
    // Glyph metrics are only exact once the bundled music font has loaded.
    void document.fonts.ready.then(() => {
      if (this.last) this.render(...this.last);
    });
  }

  /** Draws `items` (the first `explicitCount` entered by the user, the rest implicit padding). */
  render(items: readonly NoteEntry[], explicitCount: number, beats: number): void {
    this.last = [items, explicitCount, beats];
    this.element.replaceChildren();
    this.element.setAttribute('aria-label', `Pattern in ${beats}/4, ${items.length} notes and rests`);
    const width = 120 + Math.max(items.length * 34, beats * 56);
    const renderer = new Renderer(this.element as HTMLDivElement, Renderer.Backends.SVG);
    renderer.resize(width, HEIGHT);
    const ctx = renderer.getContext();
    const stave = new Stave(4, 30, width - 8);
    stave.addClef('percussion').addTimeSignature(`${beats}/4`);
    stave.setContext(ctx).draw();

    const notes = items.map((e, i) => {
      const { code, dots } = glyphOf(e);
      const note = new StaveNote({
        keys: [e.rest ? 'b/4' : 'c/5'],
        duration: code + (e.rest ? 'r' : ''),
        dots,
        clef: 'percussion',
        stemDirection: Stem.UP,
        alignCenter: e.rest && e.ticks === beats * 12,
      });
      if (dots) Dot.buildAndAttach([note], { all: true });
      if (e.accent) note.addModifier(new Articulation('a>').setPosition(Modifier.Position.ABOVE));
      if (i >= explicitCount) note.addClass('padded');
      return note;
    });

    // Tuplets first: they scale the notes' ticks, which beaming by beat relies on.
    const tuplets: Tuplet[] = [];
    for (let i = 0; i < items.length; i++) {
      if (!items[i].tuplet) continue;
      tuplets.push(new Tuplet(notes.slice(i, i + 3), { numNotes: 3, notesOccupied: 2, bracketed: true }));
      i += 2;
    }
    const beams = Beam.generateBeams(notes, {
      groups: [new Fraction(1, 4)],
      stemDirection: Stem.UP,
      beamRests: true,
      beamMiddleOnly: true,
    });
    const voice = new Voice({ numBeats: beats, beatValue: 4 }).setMode(Voice.Mode.SOFT).addTickables(notes);
    new Formatter().joinVoices([voice]).formatToStave([voice], stave);
    voice.draw(ctx, stave);
    for (const b of beams) b.setContext(ctx).draw();
    for (const t of tuplets) t.setContext(ctx).draw();

    // Scale with the container instead of VexFlow's fixed pixel size.
    const svg = this.element.querySelector('svg') as SVGSVGElement;
    svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    svg.removeAttribute('style');
    this.element.removeAttribute('style');
    this.element.style.maxWidth = `${width}px`;

    this.width = width;
    this.groups = [...svg.querySelectorAll('.vf-stavenote')];
    const centers = notes.map((n) => n.getAbsoluteX() + 6);
    this.firstX = stave.getNoteStartX();
    this.bounds = centers.map((c, i) => (i + 1 < centers.length ? (c + centers[i + 1]) / 2 : Infinity));
    this.highlighted = null;
  }

  /** Marks item `index` (or none); only touches the DOM when the item changes. */
  highlight(index: number | null): void {
    if (index === this.highlighted) return;
    if (this.highlighted !== null) this.groups[this.highlighted]?.classList.remove('playhead');
    if (index !== null) this.groups[index]?.classList.add('playhead');
    this.highlighted = index;
  }

  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    this.element.classList.toggle('disabled', disabled);
  }
}
