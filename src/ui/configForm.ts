import { validateConfig, type SessionConfig } from '../engine';
import { gridShapeError, MAX_BEATS } from '../config';
import {
  canAppend,
  entryFor,
  fitEntries,
  paddingFor,
  PRESETS,
  presetEntries,
  toSteps,
  TICKS_PER_BEAT,
  type DurationId,
  type NoteEntry,
} from '../notation/pattern';
import { StaffView } from '../notation/staff';
import { loadPattern, savePattern } from '../storage';
import { el } from './dom';

function numberField(label: string, value: number, attrs: Record<string, string>) {
  const input = el('input', { type: 'number', inputmode: 'numeric', ...attrs });
  input.value = String(value);
  return { input, wrap: el('label', { class: 'field' }, el('span', {}, label), input) };
}

/** Palette entries: SMuFL glyphs from the Bravura font VexFlow loads, plus a text label. */
const PALETTE: ReadonlyArray<{ id: DurationId; glyph: string; label: string }> = [
  { id: 'w', glyph: '\uECA2', label: 'Whole' },
  { id: 'h', glyph: '\uECA3', label: 'Half' },
  { id: 'q', glyph: '\uECA5', label: 'Quarter' },
  { id: '8', glyph: '\uECA7', label: '8th' },
  { id: '16', glyph: '\uECA9', label: '16th' },
  { id: '8t', glyph: '\uE883\uECA7', label: '8th triplet' },
  { id: '16t', glyph: '\uE883\uECA9', label: '16th triplet' },
];

function glyphButton(glyph: string, label: string): HTMLButtonElement {
  return el(
    'button',
    { type: 'button', class: 'palette-btn', title: label },
    el('span', { class: 'glyph', 'aria-hidden': 'true' }, glyph),
    el('span', { class: 'palette-label' }, label),
  );
}

/**
 * Session settings + notated one-measure pattern editor. Emits every change with its validation error.
 * Its parts are placed separately: number fields, pattern editor, validation message, and a
 * read-only copy of the staff (with the playhead) for the play screen.
 */
export class ConfigForm {
  readonly fields: HTMLElement;
  readonly editor: HTMLElement;
  readonly error = el('p', { class: 'form-error', role: 'alert' });
  private config: SessionConfig;
  /** Entered notes (source of truth); shown fitted to `patternBeats` and padded with rests. */
  private entries: NoteEntry[];
  /** Last valid beats-per-measure, which the pattern is laid out in. */
  private patternBeats: number;
  /** Rendered item (entry or padding rest) sounding at each emitted step. */
  private stepToItem: number[] = [];
  private dotted = false;
  private rest = false;
  private accent = false;
  private disabled = false;
  private readonly bpm;
  private readonly beats;
  private readonly tolerance;
  private readonly silence;
  private readonly staff = new StaffView((i) => this.toggleItem(i));
  private readonly previewStaff = new StaffView(() => {});
  private readonly durationButtons = new Map<DurationId, HTMLButtonElement>();
  private readonly dottedButton = glyphButton('\uECA5\uECB7', 'Dotted');
  private readonly restButton = glyphButton('\uE4E5', 'Rest');
  private readonly accentButton = glyphButton('\uE4A0', 'Accent');
  private readonly undoButton = el('button', { type: 'button' }, 'Undo');
  private readonly clearButton = el('button', { type: 'button' }, 'Clear');
  private readonly presets = el('select', { 'aria-label': 'Preset pattern' });

  constructor(
    initial: SessionConfig,
    private readonly onChange: (config: SessionConfig, error: string | null) => void,
  ) {
    this.config = { ...initial, steps: [...initial.steps] };
    this.entries = loadPattern(initial);
    this.patternBeats = initial.beatsPerMeasure;
    this.bpm = numberField('BPM', initial.bpm, { min: '20', max: '400', step: '1' });
    this.beats = numberField('Beats / measure', initial.beatsPerMeasure, {
      min: '1',
      max: String(MAX_BEATS),
      step: '1',
    });
    this.tolerance = numberField('Tolerance (ms)', initial.toleranceMs, { min: '1', step: '1' });
    this.silence = numberField('Silence (measures)', initial.silenceMeasures, {
      min: '1',
      step: '1',
    });

    this.fields = el(
      'div',
      { class: 'fields' },
      this.bpm.wrap,
      this.beats.wrap,
      this.tolerance.wrap,
      this.silence.wrap,
    );
    this.fields.addEventListener('input', () => this.readFields());
    this.fields.addEventListener('change', () => this.readFields());
    this.previewStaff.setDisabled(true);

    const durations = el('div', { class: 'palette-group', role: 'group', 'aria-label': 'Add note' });
    for (const p of PALETTE) {
      const btn = glyphButton(p.glyph, p.label);
      btn.addEventListener('click', () => this.append(p.id));
      this.durationButtons.set(p.id, btn);
      durations.append(btn);
    }
    this.dottedButton.addEventListener('click', () => {
      this.dotted = !this.dotted;
      this.updatePalette();
    });
    this.restButton.addEventListener('click', () => {
      this.rest = !this.rest;
      if (this.rest) this.accent = false;
      this.updatePalette();
    });
    this.accentButton.addEventListener('click', () => {
      this.accent = !this.accent;
      if (this.accent) this.rest = false;
      this.updatePalette();
    });
    this.undoButton.addEventListener('click', () => this.edit(this.shownEntries().slice(0, -1)));
    this.clearButton.addEventListener('click', () => this.edit([]));
    this.presets.append(
      el('option', { value: '' }, 'Presets…'),
      ...PRESETS.map((p) => el('option', { value: p.id }, p.label)),
    );
    this.presets.addEventListener('change', () => {
      if (this.presets.value) this.edit(presetEntries(this.presets.value, this.patternBeats));
      this.presets.value = '';
    });

    this.editor = el(
      'div',
      { class: 'pattern-editor' },
      el(
        'div',
        { class: 'palette' },
        durations,
        el('div', { class: 'palette-group' }, this.dottedButton, this.accentButton, this.restButton),
        el('div', { class: 'palette-group' }, this.undoButton, this.clearButton, this.presets),
      ),
      this.staff.element,
      el(
        'p',
        { class: 'hint' },
        'Add notes left to right. Click a note in the staff to cycle it: note → accented → rest → note.',
      ),
    );
    this.refresh();
  }

  /** Read-only staff of the current pattern, highlighting the playhead during a session. */
  get preview(): HTMLElement {
    return this.previewStaff.element;
  }

  get value(): SessionConfig {
    return { ...this.config, steps: [...this.config.steps] };
  }

  /** Current validation error, or null when the config can be used. */
  validate(): string | null {
    const c = this.config;
    if ([c.bpm, c.beatsPerMeasure, c.toleranceMs, c.silenceMeasures].some(Number.isNaN)) {
      return 'Please fill in every field with a number.';
    }
    return gridShapeError(c.beatsPerMeasure, c.subdivision) ?? validateConfig(c);
  }

  setDisabled(disabled: boolean): void {
    for (const f of [this.bpm.input, this.beats.input, this.tolerance.input, this.silence.input]) {
      f.disabled = disabled;
    }
    this.disabled = disabled;
    this.staff.setDisabled(disabled);
    this.updatePalette();
  }

  /** Highlights the note sounding at `step` (in the emitted config's steps), or none. */
  setPlayhead(step: number | null): void {
    const item = step === null ? null : (this.stepToItem[step] ?? null);
    this.staff.highlight(item);
    this.previewStaff.highlight(item);
  }

  /** Emits the initial state so the caller can show errors / enable controls. */
  emit(): void {
    const error = this.validate();
    this.error.textContent = error ?? '';
    this.onChange(this.value, error);
  }

  private shownEntries(): NoteEntry[] {
    return fitEntries(this.entries, this.patternBeats);
  }

  private append(id: DurationId): void {
    const shown = this.shownEntries();
    const entry = entryFor(id, this.dotted, this.rest);
    if (!entry || !canAppend(shown, this.patternBeats, entry)) return;
    if (this.accent) entry.accent = true;
    this.dotted = false;
    this.rest = false;
    this.accent = false;
    this.edit([...shown, entry]);
  }

  /** Cycles a rendered item note → accented → rest → note; padding rests become real entries first. */
  private toggleItem(index: number): void {
    const shown = this.shownEntries();
    const items = [...shown, ...paddingFor(shown, this.patternBeats)];
    const next = items.slice(0, Math.max(index + 1, shown.length));
    const { accent, ...plain } = next[index];
    next[index] = plain.rest ? { ...plain, rest: false } : accent ? { ...plain, rest: true } : { ...plain, accent: true };
    this.edit(next);
  }

  private edit(entries: NoteEntry[]): void {
    this.entries = entries;
    savePattern(entries);
    this.refresh();
    this.emit();
  }

  /** Re-renders the staff and palette and re-derives the engine steps from the pattern. */
  private refresh(): void {
    const beats = this.patternBeats;
    const shown = this.shownEntries();
    const items = [...shown, ...paddingFor(shown, beats)];
    this.staff.render(items, shown.length, beats);
    this.previewStaff.render(items, shown.length, beats);
    const { subdivision, steps, accents } = toSteps(shown, beats);
    this.config.subdivision = subdivision;
    this.config.steps = steps;
    if (accents.some(Boolean)) this.config.accents = accents;
    else delete this.config.accents;

    const unit = TICKS_PER_BEAT / subdivision;
    this.stepToItem = [];
    let item = 0;
    let itemEnd = items[0].ticks;
    for (let s = 0; s < steps.length; s++) {
      while (s * unit >= itemEnd) itemEnd += items[++item].ticks;
      this.stepToItem.push(item);
    }
    this.updatePalette();
  }

  private updatePalette(): void {
    const shown = this.shownEntries();
    const fits = (id: DurationId, dotted: boolean): boolean => {
      const e = entryFor(id, dotted, this.rest);
      return e !== null && canAppend(shown, this.patternBeats, e);
    };
    if (this.dotted && !PALETTE.some((p) => fits(p.id, true))) this.dotted = false;
    for (const [id, btn] of this.durationButtons) btn.disabled = this.disabled || !fits(id, this.dotted);
    this.dottedButton.disabled = this.disabled || !PALETTE.some((p) => fits(p.id, true));
    this.restButton.disabled = this.disabled;
    this.accentButton.disabled = this.disabled;
    this.dottedButton.setAttribute('aria-pressed', String(this.dotted));
    this.restButton.setAttribute('aria-pressed', String(this.rest));
    this.accentButton.setAttribute('aria-pressed', String(this.accent));
    this.undoButton.disabled = this.disabled || shown.length === 0;
    this.clearButton.disabled = this.disabled || shown.length === 0;
    this.presets.disabled = this.disabled;
  }

  private readFields(): void {
    const c = this.config;
    const beats = this.beats.input.valueAsNumber;
    c.bpm = this.bpm.input.valueAsNumber;
    c.toleranceMs = this.tolerance.input.valueAsNumber;
    c.silenceMeasures = this.silence.input.valueAsNumber;
    c.beatsPerMeasure = beats;
    // An unusable beat count keeps the last pattern layout until it becomes valid again;
    // entries are only cut to the new measure once the user edits the pattern.
    if (gridShapeError(beats, 1) === null && beats !== this.patternBeats) {
      this.patternBeats = beats;
      this.refresh();
    }
    this.emit();
  }
}
