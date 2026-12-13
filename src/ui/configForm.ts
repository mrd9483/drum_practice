import { validateConfig, type SessionConfig, type Voice } from '../engine';
import { gridShapeError, MAX_BEATS } from '../config';
import {
  canAppend,
  entryFor,
  fitEntries,
  fromSteps,
  paddingFor,
  PRESETS,
  presetEntries,
  STEP_SUBDIVISIONS,
  toKitSteps,
  TICKS_PER_BEAT,
  type DurationId,
  type NoteEntry,
} from '../notation/pattern';
import { StaffView, type Head, type StaffItem } from '../notation/staff';
import { loadLine, loadPattern, saveLine, savePattern } from '../storage';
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

/** The form's part of a practice setup: the number fields and every line of the pattern. */
export interface FormSetup {
  bpm: number;
  beatsPerMeasure: number;
  toleranceMs: number;
  silenceMeasures: number;
  snare: NoteEntry[];
  hihat: NoteEntry[];
  kick: NoteEntry[];
}

const VOICE_LABEL: ReadonlyArray<readonly [Voice, string]> = [
  ['hihat', 'Hi-hat'],
  ['snare', 'Snare'],
  ['kick', 'Kick pedal'],
];

const LINE_HINT: Record<Voice, string> = {
  snare: 'Add notes left to right. Click a note in the staff to cycle it: note → accented → rest → note.',
  hihat: 'Hi-hat line (x noteheads). Add notes left to right; click a note to turn it into a rest and back.',
  kick: 'Kick pedal line (stems down). Add notes left to right; click a note to turn it into a rest and back.',
};

/**
 * Session settings + notated one-measure pattern editor with a snare line and optional
 * hi-hat and kick lines. Emits every change with its validation error. Its parts are placed separately:
 * number fields, pattern editor, validation message, and a read-only copy of the staff (with
 * the playhead) for the play screen.
 */
export class ConfigForm {
  readonly fields: HTMLElement;
  readonly editor: HTMLElement;
  readonly error = el('p', { class: 'form-error', role: 'alert' });
  private config: SessionConfig;
  /** Entered notes per line (source of truth); shown fitted to `patternBeats` and padded with rests. */
  private lines: Record<Voice, NoteEntry[]>;
  /** The line the palette and staff clicks edit. */
  private voice: Voice = 'snare';
  /** Last valid beats-per-measure, which the pattern is laid out in. */
  private patternBeats: number;
  private dotted = false;
  private rest = false;
  private accent = false;
  private disabled = false;
  private readonly bpm;
  private readonly beats;
  private readonly tolerance;
  private readonly silence;
  private readonly staff = new StaffView((tick) => this.toggleAt(tick));
  private readonly previewStaff = new StaffView(() => {});
  private readonly voiceButtons = new Map<Voice, HTMLButtonElement>();
  private readonly durationButtons = new Map<DurationId, HTMLButtonElement>();
  private readonly dottedButton = glyphButton('\uECA5\uECB7', 'Dotted');
  private readonly restButton = glyphButton('\uE4E5', 'Rest');
  private readonly accentButton = glyphButton('\uE4A0', 'Accent');
  private readonly undoButton = el('button', { type: 'button' }, 'Undo');
  private readonly clearButton = el('button', { type: 'button' }, 'Clear');
  private readonly presets = el('select', { 'aria-label': 'Preset pattern' });
  private readonly hint = el('p', { class: 'hint' });

  constructor(
    initial: SessionConfig,
    private readonly onChange: (config: SessionConfig, error: string | null) => void,
  ) {
    this.config = { ...initial, steps: [...initial.steps] };
    const beats = initial.beatsPerMeasure;
    this.lines = { snare: loadPattern(initial), hihat: loadLine('hihat', beats), kick: loadLine('kick', beats) };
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

    const voiceSwitch = el('div', { class: 'voice-switch', role: 'group', 'aria-label': 'Line to edit' });
    for (const [voice, label] of VOICE_LABEL) {
      const btn = el('button', { type: 'button' }, label);
      btn.addEventListener('click', () => {
        this.voice = voice;
        if (voice !== 'snare') this.accent = false;
        this.refresh();
      });
      this.voiceButtons.set(voice, btn);
      voiceSwitch.append(btn);
    }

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
      if (this.presets.value) {
        const entries = presetEntries(this.presets.value, this.patternBeats);
        // Only the snare line has accents.
        this.edit(this.voice === 'snare' ? entries : entries.map(({ accent: _a, ...e }) => e));
      }
      this.presets.value = '';
    });

    this.editor = el(
      'div',
      { class: 'pattern-editor' },
      voiceSwitch,
      el(
        'div',
        { class: 'palette' },
        durations,
        el('div', { class: 'palette-group' }, this.dottedButton, this.accentButton, this.restButton),
        el('div', { class: 'palette-group' }, this.undoButton, this.clearButton, this.presets),
      ),
      this.staff.element,
      this.hint,
    );
    this.refresh();
  }

  /** Read-only staff of the current pattern, highlighting the playhead during a session. */
  get preview(): HTMLElement {
    return this.previewStaff.element;
  }

  get value(): SessionConfig {
    const c = this.config;
    return {
      ...c,
      steps: [...c.steps],
      ...(c.hihatSteps ? { hihatSteps: [...c.hihatSteps] } : {}),
      ...(c.kickSteps ? { kickSteps: [...c.kickSteps] } : {}),
    };
  }

  /** The number fields and every line as entered (fitted to the measure). */
  get setup(): FormSetup {
    const c = this.config;
    return {
      bpm: c.bpm,
      beatsPerMeasure: c.beatsPerMeasure,
      toleranceMs: c.toleranceMs,
      silenceMeasures: c.silenceMeasures,
      snare: this.shownEntries('snare'),
      hihat: this.shownEntries('hihat'),
      kick: this.shownEntries('kick'),
    };
  }

  /** Replaces the fields and every line (e.g. a lesson plan step), saves them and emits. */
  apply(setup: FormSetup): void {
    this.bpm.input.value = String(setup.bpm);
    this.beats.input.value = String(setup.beatsPerMeasure);
    this.tolerance.input.value = String(setup.toleranceMs);
    this.silence.input.value = String(setup.silenceMeasures);
    this.lines = { snare: [...setup.snare], hihat: [...setup.hihat], kick: [...setup.kick] };
    savePattern(this.lines.snare);
    saveLine('hihat', this.lines.hihat);
    saveLine('kick', this.lines.kick);
    this.readFields(true);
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

  /** Highlights the notes sounding at `step` (in the emitted config's steps), or none. */
  setPlayhead(step: number | null): void {
    const tick = step === null ? null : step * (TICKS_PER_BEAT / this.config.subdivision);
    this.staff.highlight(tick);
    this.previewStaff.highlight(tick);
  }

  /** Emits the initial state so the caller can show errors / enable controls. */
  emit(): void {
    const error = this.validate();
    this.error.textContent = error ?? '';
    this.onChange(this.value, error);
  }

  private shownEntries(voice: Voice = this.voice): NoteEntry[] {
    return fitEntries(this.lines[voice], this.patternBeats);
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

  /**
   * Cycles the edited line's item sounding at `tick` (a staff click): snare note → accented
   * → rest → note, hi-hat and kick note → rest → note. Padding rests become real entries first.
   */
  private toggleAt(tick: number): void {
    const shown = this.shownEntries();
    const items = [...shown, ...paddingFor(shown, this.patternBeats)];
    let start = 0;
    const index = items.findIndex((e) => {
      const hit = tick >= start && tick < start + e.ticks;
      start += e.ticks;
      return hit;
    });
    if (index < 0) return;
    const next = items.slice(0, Math.max(index + 1, shown.length));
    const { accent, ...plain } = next[index];
    next[index] =
      plain.rest || this.voice !== 'snare'
        ? { ...plain, rest: !plain.rest }
        : accent
          ? { ...plain, rest: true }
          : { ...plain, accent: true };
    this.edit(next);
  }

  private edit(entries: NoteEntry[]): void {
    this.lines[this.voice] = entries;
    if (this.voice === 'snare') savePattern(entries);
    else saveLine(this.voice, entries);
    this.refresh();
    this.emit();
  }

  /**
   * Staff items of one line as entered (padding rests in grey), each note sounding `head`;
   * accents only on the snare.
   */
  private lineItems(voice: Voice, head: Head): StaffItem[] {
    const shown = this.shownEntries(voice);
    return [...shown, ...paddingFor(shown, this.patternBeats)].map((entry, i) => ({
      entry: voice === 'snare' || !entry.accent ? entry : { ...entry, accent: undefined },
      heads: entry.rest ? [] : [head],
      padded: i >= shown.length,
    }));
  }

  /**
   * The hands voice when the hi-hat line is shown: hi-hat and snare as one stems-up voice, as
   * drum music writes them. For the preview, re-notated from the onsets of either line. For
   * the editor (`editing` = the line being edited), laid out on equal slots that also cover
   * every item of that line, rests included, so a note turned into a rest stays clickable.
   */
  private handsItems(
    grid: { subdivision: number; steps: boolean[]; accents: boolean[]; hihatSteps: boolean[] },
    editing: Voice | null = null,
  ): StaffItem[] {
    const { subdivision, steps, accents, hihatSteps } = grid;
    const unit = TICKS_PER_BEAT / subdivision;
    const at = (tick: number, entry: NoteEntry): StaffItem => {
      const step = tick / unit;
      if (!Number.isInteger(step) || !(steps[step] || hihatSteps[step])) return { entry: { ...entry, rest: true }, heads: [], padded: false };
      const heads: Head[] = [...(hihatSteps[step] ? (['hihat'] as const) : []), ...(steps[step] ? (['snare'] as const) : [])];
      return { entry: accents[step] ? { ...entry, rest: false, accent: true } : { ...entry, rest: false }, heads, padded: false };
    };
    if (editing === 'snare' || editing === 'hihat') {
      const shown = this.shownEntries(editing);
      const ticks: number[] = [];
      let pos = 0;
      for (const e of [...shown, ...paddingFor(shown, this.patternBeats)]) {
        ticks.push(pos);
        pos += e.ticks;
      }
      steps.forEach((on, i) => (on || hihatSteps[i]) && ticks.push(i * unit));
      const slotSub = STEP_SUBDIVISIONS.find((s) => ticks.every((t) => t % (TICKS_PER_BEAT / s) === 0));
      // Equal slots need a single note value. A measure mixing triplets and 16ths can't have
      // them, so the edited line is drawn alone, as typed, keeping every item clickable.
      if (slotSub === undefined || slotSub > 6) return this.lineItems(editing, editing);
      const slot = TICKS_PER_BEAT / slotSub;
      const tuplet = slotSub === 3 || slotSub === 6;
      return Array.from({ length: (this.patternBeats * TICKS_PER_BEAT) / slot }, (_, i) =>
        at(i * slot, tuplet ? { ticks: slot, rest: true, tuplet: true } : { ticks: slot, rest: true }),
      );
    }
    let pos = 0;
    return fromSteps(
      steps.map((on, i) => on || hihatSteps[i]),
      subdivision,
    ).map((e) => {
      const item = at(pos, e);
      pos += e.ticks;
      return item;
    });
  }

  /** Re-renders the staves and palette and re-derives the engine steps from every line. */
  private refresh(): void {
    const beats = this.patternBeats;
    const shown = { snare: this.shownEntries('snare'), hihat: this.shownEntries('hihat'), kick: this.shownEntries('kick') };
    const grid = toKitSteps(shown, beats);
    const hasHihat = grid.hihatSteps.some(Boolean);
    const hasKick = grid.kickSteps.some(Boolean);
    this.config.subdivision = grid.subdivision;
    this.config.steps = grid.steps;
    if (grid.accents.some(Boolean)) this.config.accents = grid.accents;
    else delete this.config.accents;
    if (hasHihat) this.config.hihatSteps = grid.hihatSteps;
    else delete this.config.hihatSteps;
    if (hasKick) this.config.kickSteps = grid.kickSteps;
    else delete this.config.kickSteps;

    // A line shows while it has notes; the editor also shows the line being edited.
    const kick = this.lineItems('kick', 'kick');
    const previewHands = hasHihat ? this.handsItems(grid) : this.lineItems('snare', 'snare');
    // Editing the hi-hat line shows the merged voice even before it has notes; editing the
    // snare without a hi-hat line shows the snare as typed.
    const editHands =
      hasHihat || this.voice === 'hihat' ? this.handsItems(grid, this.voice) : this.lineItems('snare', 'snare');
    this.staff.render(editHands, hasKick || this.voice === 'kick' ? kick : null, beats, this.voice === 'kick' ? 'down' : 'up');
    this.previewStaff.render(previewHands, hasKick ? kick : null, beats);
    for (const [voice, btn] of this.voiceButtons) btn.setAttribute('aria-pressed', String(voice === this.voice));
    this.hint.textContent = LINE_HINT[this.voice];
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
    for (const btn of this.voiceButtons.values()) btn.disabled = this.disabled;
    this.dottedButton.disabled = this.disabled || !PALETTE.some((p) => fits(p.id, true));
    this.restButton.disabled = this.disabled;
    this.accentButton.disabled = this.disabled || this.voice !== 'snare';
    this.dottedButton.setAttribute('aria-pressed', String(this.dotted));
    this.restButton.setAttribute('aria-pressed', String(this.rest));
    this.accentButton.setAttribute('aria-pressed', String(this.accent));
    this.undoButton.disabled = this.disabled || shown.length === 0;
    this.clearButton.disabled = this.disabled || shown.length === 0;
    this.presets.disabled = this.disabled;
  }

  /** `relayout`: re-render even when the beat count is unchanged (both lines were replaced). */
  private readFields(relayout = false): void {
    const c = this.config;
    const beats = this.beats.input.valueAsNumber;
    c.bpm = this.bpm.input.valueAsNumber;
    c.toleranceMs = this.tolerance.input.valueAsNumber;
    c.silenceMeasures = this.silence.input.valueAsNumber;
    c.beatsPerMeasure = beats;
    // An unusable beat count keeps the last pattern layout until it becomes valid again;
    // entries are only cut to the new measure once the user edits the pattern.
    const resized = gridShapeError(beats, 1) === null && beats !== this.patternBeats;
    if (resized) this.patternBeats = beats;
    if (resized || relayout) this.refresh();
    this.emit();
  }
}
