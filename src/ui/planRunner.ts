import { formatPercent } from '../format';
import type { HistoryEntry, PlanTag } from '../history';
import { describeStep, type LessonPlan, type SetupSnapshot } from '../plans';
import { el } from './dom';

export interface PlanRunnerDeps {
  /** The setup in the form now; restored when the plan ends. */
  currentSetup(): SetupSnapshot;
  loadSetup(setup: SetupSnapshot): void;
  /** Starts a session with the loaded setup; false when the setup can't be played. */
  startSession(): boolean;
  showSummary(summary: HTMLElement): void;
  /** A plan started or ended, or its state changed (rest, pause): refresh controls. */
  onChange(): void;
}

type Phase = 'playing' | 'rest' | 'paused';

interface Run {
  plan: LessonPlan;
  /** Shared by this play-through's sessions (PlanTag.run). */
  id: string;
  step: number;
  phase: Phase;
  /** Rest end (performance.now ms) while resting, or the remaining ms while paused from a rest. */
  restUntil: number;
  /** Why the plan is paused, shown in the banner. */
  message: string;
  /** The session saved for each step, null where none was. */
  results: Array<HistoryEntry | null>;
  /** The setup before the plan started. */
  before: SetupSnapshot;
}

/**
 * Plays a lesson plan as ordinary sessions, one per step: loads the step's setup, starts the
 * session, and after it ends rests for the plan's rest time before the next step. Stopping a
 * session pauses the plan. At the end it shows a summary of every step and restores the setup.
 */
export class PlanRunner {
  readonly element = el('section', { class: 'plan-bar', hidden: '', 'aria-live': 'polite' });
  private readonly title = el('p', { class: 'plan-bar-title' });
  private readonly detail = el('p', { class: 'plan-bar-detail' });
  private readonly actions = el('div', { class: 'row' });
  private run: Run | null = null;
  private timer: number | undefined;

  constructor(private readonly deps: PlanRunnerDeps) {
    this.element.append(el('div', {}, this.title, this.detail), this.actions);
  }

  get active(): boolean {
    return this.run !== null;
  }

  /** Between sessions (resting or paused): the Start button then runs the next session. */
  get waiting(): boolean {
    return this.run !== null && this.run.phase !== 'playing';
  }

  /** Label for the Start button while waiting. */
  get startLabel(): string {
    return this.run?.phase === 'paused' ? 'Start step' : 'Start next step now';
  }

  /** The tag for the session being played, or null outside a plan. */
  get tag(): PlanTag | null {
    const r = this.run;
    if (!r) return null;
    return { id: r.plan.id, name: r.plan.name, run: r.id, step: r.step, steps: r.plan.steps.length };
  }

  /** Call inside the user's click: the first session starts right away. */
  start(plan: LessonPlan): void {
    if (this.run || plan.steps.length === 0) return;
    this.run = {
      plan,
      id: crypto.randomUUID(),
      step: 0,
      phase: 'playing',
      restUntil: 0,
      message: '',
      results: plan.steps.map(() => null),
      before: this.deps.currentSetup(),
    };
    this.element.hidden = false;
    this.playStep();
  }

  /** Start button while waiting: skip the rest, or play the paused step. */
  startNow(): void {
    if (this.waiting) this.playStep();
  }

  /** The current step's session ended; `entry` is what was saved (null when nothing was played). */
  stepFinished(entry: HistoryEntry | null, endedEarly: boolean): void {
    const r = this.run;
    if (!r || r.phase !== 'playing') return;
    r.results[r.step] = entry ?? r.results[r.step];
    if (entry === null || endedEarly) {
      this.pause(entry === null ? 'Nothing was played in that step.' : 'You stopped that step.');
      return;
    }
    if (r.step + 1 >= r.plan.steps.length) {
      this.end(true);
      return;
    }
    r.step++;
    r.phase = 'rest';
    r.restUntil = performance.now() + r.plan.restSeconds * 1000;
    if (r.plan.restSeconds === 0) {
      this.playStep();
      return;
    }
    this.tick();
    this.timer = window.setInterval(() => this.tick(), 200);
    this.deps.onChange();
  }

  /** Ends the plan: shows the summary of the steps so far and restores the setup from before it. */
  end(completed = false): void {
    const r = this.run;
    if (!r) return;
    window.clearInterval(this.timer);
    this.run = null;
    this.element.hidden = true;
    this.deps.loadSetup(r.before);
    this.deps.showSummary(summary(r, completed));
    this.deps.onChange();
  }

  private playStep(): void {
    const r = this.run as Run;
    window.clearInterval(this.timer);
    this.deps.loadSetup(r.plan.steps[r.step]);
    r.phase = 'playing';
    this.render();
    if (!this.deps.startSession()) {
      this.pause('This step’s setup can’t be played. Skip it, or end the plan and fix it in Set up.');
      return;
    }
    this.deps.onChange();
  }

  private pause(message: string): void {
    const r = this.run as Run;
    window.clearInterval(this.timer);
    r.phase = 'paused';
    r.message = message;
    this.render();
    this.deps.onChange();
  }

  private tick(): void {
    const r = this.run;
    if (!r || r.phase !== 'rest') return;
    if (performance.now() >= r.restUntil) {
      this.playStep();
      return;
    }
    this.render();
  }

  private render(): void {
    const r = this.run as Run;
    const n = r.plan.steps.length;
    const step = r.plan.steps[r.step];
    const actions: HTMLButtonElement[] = [];
    const button = (label: string, onClick: () => void, cls = ''): void => {
      const b = el('button', { type: 'button', ...(cls ? { class: cls } : {}) }, label);
      b.addEventListener('click', onClick);
      actions.push(b);
    };
    if (r.phase === 'playing') {
      this.title.textContent = `${r.plan.name} · step ${r.step + 1} of ${n}`;
      this.detail.textContent = describeStep(step);
    } else if (r.phase === 'rest') {
      const left = Math.max(0, Math.ceil((r.restUntil - performance.now()) / 1000));
      this.title.textContent = `Rest · step ${r.step + 1} of ${n} starts in ${left} s`;
      this.detail.textContent = `Next: ${describeStep(step)}`;
      button('Pause', () => this.pause('Plan paused.'), 'ghost');
    } else {
      this.title.textContent = `${r.plan.name} · paused at step ${r.step + 1} of ${n}`;
      this.detail.textContent = `${r.message} Next: ${describeStep(step)}`;
      if (r.step + 1 < n) {
        button('Skip step', () => {
          r.step++;
          this.render();
        }, 'ghost');
      }
    }
    button('End plan', () => this.end(), 'ghost');
    // Only rebuild the buttons when they change, so a focused one isn't replaced every tick.
    const labels = actions.map((b) => b.textContent).join('|');
    if (this.actions.dataset.labels !== labels || r.phase === 'paused') {
      this.actions.dataset.labels = labels;
      this.actions.replaceChildren(...actions);
    }
  }
}

/** Steps played with their scores, plus the average perfect % over the steps that were played. */
function summary(r: Run, completed: boolean): HTMLElement {
  const played = r.results.filter((e): e is HistoryEntry => e !== null);
  const avg = played.length === 0 ? null : played.reduce((s, e) => s + e.percent.perfect, 0) / played.length;
  const rows = r.plan.steps.map((step, i) => {
    const e = r.results[i];
    return el(
      'tr',
      {},
      el('td', { class: 'num' }, String(i + 1)),
      el('td', {}, describeStep(step)),
      el('td', { class: 'num perfect' }, e ? formatPercent(e.percent.perfect) : '—'),
      el('td', { class: 'num' }, e ? `${Math.round(e.meanAbsDeviationMs)} ms` : '—'),
    );
  });
  return el(
    'div',
    { class: 'plan-summary' },
    el('h3', {}, completed ? `Plan complete: ${r.plan.name}` : `Plan ended: ${r.plan.name}`),
    el(
      'p',
      { class: 'hint' },
      avg === null
        ? 'No steps were played.'
        : `${played.length} of ${r.plan.steps.length} steps played · average ${formatPercent(avg)} perfect. ` +
            'Each step is saved in Progress.',
    ),
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        {},
        el('thead', {}, el('tr', {}, ...['Step', 'Setup', 'Perfect', 'Off on average'].map((h) => el('th', {}, h)))),
        el('tbody', {}, ...rows),
      ),
    ),
  );
}
