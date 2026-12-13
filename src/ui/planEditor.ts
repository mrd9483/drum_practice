import type { PlanStore } from '../planStore';
import {
  DEFAULT_REST_SECONDS,
  MAX_BPM,
  MAX_PLAN_NAME,
  MAX_PLAN_STEPS,
  MAX_REST_SECONDS,
  MIN_BPM,
  describeStep,
  parsePlan,
  parseSnapshot,
  tempoSteps,
  type LessonPlan,
  type SetupSnapshot,
} from '../plans';
import { readKey, writeKey } from '../storage';
import { el } from './dom';

export interface PlanEditorDeps {
  /** The setup currently in the form (may be incomplete while the user edits it). */
  currentSetup(): SetupSnapshot;
  /** Puts a step's setup into the form. */
  loadSetup(step: SetupSnapshot): void;
  startPlan(plan: LessonPlan): void;
}

const SELECTED_KEY = 'metro-practice.plan-selected.v1';

const icon = (d: string): string =>
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" ' +
  `stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg>`;
const ICONS = {
  up: icon('M8 13V3M4 7l4-4 4 4'),
  down: icon('M8 3v10M4 9l4 4 4-4'),
  load: icon('M8 2v8M5 7l3 3 3-3M3 13.5h10'),
  replace: icon('M12.5 6A5 5 0 0 0 3.6 5M3.5 10a5 5 0 0 0 8.9 1M3.5 2.5V5H6M12.5 13.5V11H10'),
  remove: icon('M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5'),
} as const;
type StepAction = keyof typeof ICONS;

function numberField(label: string, attrs: Record<string, string>) {
  const input = el('input', { type: 'number', inputmode: 'numeric', ...attrs });
  return { input, wrap: el('label', { class: 'field' }, el('span', {}, label), input) };
}

const SETUP_INVALID = 'Fix the current setup first; it has a field or pattern the app can’t play.';

/**
 * Lesson plan card for the Set up tab: pick or create a plan, name it, set the rest between
 * steps, and build its ordered steps from the current setup (one at a time or as a tempo
 * ladder). Every edit is saved through the store; call `render()` from the store's onChange.
 */
export class PlanEditor {
  readonly element: HTMLElement;
  private selectedId: string | null = readKey(SELECTED_KEY);
  /** Disabling the fieldset disables every control in the card at once. */
  private readonly body = el('fieldset', { class: 'plan-body' });
  private readonly picker = el('select', { 'aria-label': 'Lesson plan' });
  private readonly newButton = el('button', { type: 'button', class: 'ghost' }, 'New');
  private readonly deleteButton = el('button', { type: 'button', class: 'ghost' }, 'Delete');
  private readonly headerControls = el('div', { class: 'row plan-picker' }, this.picker, this.newButton, this.deleteButton);
  private readonly empty: HTMLElement;
  private readonly editor: HTMLElement;
  private readonly name = el('input', { type: 'text', maxlength: String(MAX_PLAN_NAME), autocomplete: 'off' });
  private readonly rest = numberField('Rest (s)', { min: '0', max: String(MAX_REST_SECONDS), step: '1' });
  private readonly steps = el('ol', { class: 'plan-steps' });
  private readonly addButton = el('button', { type: 'button' }, 'Add current setup');
  private readonly tempo = el('details', { class: 'plan-tempo' });
  private readonly tempoStart = numberField('Start BPM', { min: String(MIN_BPM), max: String(MAX_BPM), step: '1' });
  private readonly tempoStep = numberField('Step BPM', { step: '1', value: '5' });
  private readonly tempoCount = numberField('Steps', { min: '1', max: String(MAX_PLAN_STEPS), step: '1', value: '5' });
  private readonly tempoAdd = el('button', { type: 'button' }, 'Add');
  private readonly tempoHint = el('p', { class: 'hint' });
  private readonly error = el('p', { class: 'form-error', role: 'alert' });
  private readonly startButton = el('button', { type: 'button', class: 'primary' }, 'Start plan');

  constructor(
    private readonly store: PlanStore,
    private readonly deps: PlanEditorDeps,
  ) {
    const emptyNew = el('button', { type: 'button' }, 'New plan');
    this.empty = el(
      'div',
      { class: 'plan-empty' },
      el('p', { class: 'hint' }, 'A plan plays several setups back to back, with a short rest between them.'),
      emptyNew,
    );
    this.tempo.append(
      el('summary', {}, 'Tempo steps…'),
      el('div', { class: 'row' }, this.tempoStart.wrap, this.tempoStep.wrap, this.tempoCount.wrap, this.tempoAdd),
      this.tempoHint,
    );
    this.editor = el(
      'div',
      { class: 'plan-editor' },
      el(
        'div',
        { class: 'plan-fields' },
        el('label', { class: 'field' }, el('span', {}, 'Name'), this.name),
        this.rest.wrap,
      ),
      this.steps,
      el('div', { class: 'row' }, this.addButton),
      this.tempo,
      el('div', { class: 'row' }, this.startButton),
    );
    this.body.append(
      el('div', { class: 'row spread' }, el('h2', {}, 'Lesson plan'), this.headerControls),
      this.empty,
      this.editor,
      this.error,
    );
    this.element = el('section', { class: 'card plan-card' }, this.body);

    this.picker.addEventListener('change', () => {
      this.select(this.picker.value);
      this.error.textContent = '';
      this.render();
    });
    this.newButton.addEventListener('click', () => this.newPlan());
    emptyNew.addEventListener('click', () => this.newPlan());
    this.deleteButton.addEventListener('click', () => void this.deletePlan());
    this.name.addEventListener('change', () => {
      if (this.name.value.trim() !== this.plan?.name) this.edit({ name: this.name.value }, 'Give the plan a name.');
    });
    this.rest.input.addEventListener('change', () => {
      const restSeconds = this.rest.input.valueAsNumber;
      if (restSeconds === this.plan?.restSeconds) return;
      this.edit({ restSeconds }, `Rest must be a whole number of seconds from 0 to ${MAX_REST_SECONDS}.`);
    });
    this.addButton.addEventListener('click', () => {
      const step = this.currentStep();
      if (step) this.editSteps((steps) => [...steps, step]);
    });
    this.tempo.addEventListener('toggle', () => {
      if (!this.tempo.open) return;
      const { bpm } = this.deps.currentSetup();
      if (Number.isFinite(bpm)) this.tempoStart.input.value = String(bpm);
      this.updateTempo();
    });
    this.tempo.addEventListener('input', () => this.updateTempo());
    this.tempoAdd.addEventListener('click', () => this.addTempoSteps());
    this.startButton.addEventListener('click', () => {
      const plan = this.plan;
      if (plan) this.deps.startPlan(plan);
    });
    this.render();
  }

  /** Re-reads the store's plans and redraws the card. */
  render(): void {
    const plans = this.store.plans;
    if (!plans.some((p) => p.id === this.selectedId)) this.select(plans[0]?.id ?? null);
    const plan = this.plan;
    this.picker.replaceChildren(...plans.map((p) => el('option', { value: p.id }, p.name)));
    this.picker.value = plan?.id ?? '';
    this.headerControls.hidden = !plan;
    this.empty.hidden = !!plan;
    this.editor.hidden = !plan;
    if (!plan) return;
    // Don't overwrite a field the user is typing in.
    if (document.activeElement !== this.name) this.name.value = plan.name;
    if (document.activeElement !== this.rest.input) this.rest.input.value = String(plan.restSeconds);
    this.steps.replaceChildren(...plan.steps.map((s, i) => this.stepRow(s, i, plan.steps.length)));
    this.addButton.disabled = plan.steps.length >= MAX_PLAN_STEPS;
    this.startButton.disabled = plan.steps.length === 0;
    this.updateTempo();
  }

  /** Disables every control, e.g. while a session or plan is playing. */
  setDisabled(disabled: boolean): void {
    this.body.disabled = disabled;
  }

  private get plan(): LessonPlan | undefined {
    return this.store.plans.find((p) => p.id === this.selectedId);
  }

  private select(id: string | null): void {
    this.selectedId = id;
    writeKey(SELECTED_KEY, id);
  }

  private stepRow(step: SetupSnapshot, i: number, count: number): HTMLElement {
    const n = i + 1;
    const button = (action: StepAction, label: string, onClick: () => void, disabled = false): HTMLButtonElement => {
      const b = el('button', { type: 'button', class: 'icon-button', title: label, 'aria-label': `${label} (step ${n})` });
      b.innerHTML = ICONS[action];
      b.dataset.action = action;
      b.disabled = disabled;
      b.addEventListener('click', onClick);
      return b;
    };
    return el(
      'li',
      { class: 'plan-step' },
      el('span', { class: 'plan-step-num' }, String(n)),
      el('span', { class: 'plan-step-text' }, describeStep(step)),
      el(
        'span',
        { class: 'plan-step-actions' },
        button('up', 'Move up', () => this.moveStep(i, -1), i === 0),
        button('down', 'Move down', () => this.moveStep(i, 1), i === count - 1),
        button('load', 'Load into setup', () => this.deps.loadSetup(step)),
        button('replace', 'Replace with current setup', () => {
          const current = this.currentStep();
          if (current) this.editSteps((steps) => steps.map((s, j) => (j === i ? current : s)));
        }),
        // A plan keeps at least one step; delete the plan to remove the last one.
        button('remove', 'Remove step', () => this.editSteps((steps) => steps.filter((_, j) => j !== i)), count === 1),
      ),
    );
  }

  private moveStep(i: number, by: -1 | 1): void {
    const to = i + by;
    const moved = this.editSteps((steps) => {
      const next = [...steps];
      [next[i], next[to]] = [next[to], next[i]];
      return next;
    });
    if (!moved) return;
    // Keep focus on the moved step's button (the list was redrawn), or its other arrow at an end.
    const row = this.steps.children[to];
    const same = row?.querySelector<HTMLButtonElement>(`[data-action="${by < 0 ? 'up' : 'down'}"]`);
    const other = row?.querySelector<HTMLButtonElement>(`[data-action="${by < 0 ? 'down' : 'up'}"]`);
    (same && !same.disabled ? same : other)?.focus();
  }

  /** The form's setup if the app can play it; otherwise shows why not and returns null. */
  private currentStep(): SetupSnapshot | null {
    const step = parseSnapshot(this.deps.currentSetup());
    this.error.textContent = step ? '' : SETUP_INVALID;
    return step;
  }

  private editSteps(change: (steps: SetupSnapshot[]) => SetupSnapshot[]): boolean {
    const plan = this.plan;
    return plan ? this.edit({ steps: change(plan.steps) }, `A plan has 1 to ${MAX_PLAN_STEPS} steps.`) : false;
  }

  /** Saves the selected plan with `patch`; an invalid result shows `invalid` and reverts the fields. */
  private edit(patch: Partial<LessonPlan>, invalid: string): boolean {
    const plan = this.plan;
    if (!plan) return false;
    const next = parsePlan({ ...plan, ...patch });
    if (!next) {
      this.error.textContent = invalid;
      this.render();
      return false;
    }
    this.error.textContent = '';
    void this.store.save(next);
    return true;
  }

  private newPlan(): void {
    const step = this.currentStep();
    if (!step) return;
    const names = new Set(this.store.plans.map((p) => p.name));
    let n = 1;
    while (names.has(`Plan ${n}`)) n++;
    const plan: LessonPlan = {
      id: crypto.randomUUID(),
      name: `Plan ${n}`,
      restSeconds: DEFAULT_REST_SECONDS,
      steps: [step],
      updatedAt: new Date().toISOString(),
    };
    this.select(plan.id);
    void this.store.save(plan);
    this.name.focus();
    this.name.select();
  }

  private async deletePlan(): Promise<void> {
    const plan = this.plan;
    if (!plan || !confirm(`Delete the plan “${plan.name}”?`)) return;
    try {
      await this.store.remove(plan.id);
      this.error.textContent = '';
    } catch {
      this.error.textContent = 'Couldn’t delete the plan from your account. Check your connection and try again.';
    }
  }

  /** Tempo builder values, or null when one is out of range. */
  private tempoValues(): { start: number; step: number; count: number } | null {
    const start = this.tempoStart.input.valueAsNumber;
    const step = this.tempoStep.input.valueAsNumber;
    const count = this.tempoCount.input.valueAsNumber;
    const valid =
      start >= MIN_BPM && start <= MAX_BPM && Number.isFinite(step) && Number.isInteger(count) && count >= 1 && count <= MAX_PLAN_STEPS;
    return valid ? { start, step, count } : null;
  }

  /** Room left in the selected plan for more steps. */
  private get room(): number {
    return MAX_PLAN_STEPS - (this.plan?.steps.length ?? MAX_PLAN_STEPS);
  }

  private updateTempo(): void {
    const values = this.tempoValues();
    const room = this.room;
    this.tempoAdd.disabled = !values || room === 0;
    if (room === 0) {
      this.tempoHint.textContent = `The plan is full (${MAX_PLAN_STEPS} steps).`;
    } else if (!values) {
      this.tempoHint.textContent = `Start ${MIN_BPM}–${MAX_BPM} BPM, 1–${MAX_PLAN_STEPS} steps.`;
    } else {
      const n = Math.min(values.count, room);
      const last = Math.min(MAX_BPM, Math.max(MIN_BPM, values.start + (n - 1) * values.step));
      this.tempoHint.textContent = `Adds ${n} step${n === 1 ? '' : 's'} with the current setup: ${values.start} → ${last} BPM.`;
    }
  }

  private addTempoSteps(): void {
    const values = this.tempoValues();
    const base = values && this.currentStep();
    if (!values || !base) return;
    const added = tempoSteps(base, values.start, values.step, values.count).slice(0, this.room);
    if (this.editSteps((steps) => [...steps, ...added])) this.tempo.open = false;
  }
}
