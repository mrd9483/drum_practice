import {
  CALIBRATION_CONFIG,
  CALIBRATION_COUNT_IN_MEASURES,
  CALIBRATION_MEASURES,
  CALIBRATION_WINDOW_MS,
  computeOffset,
  describeOffset,
  dominantKind,
  INPUT_KIND_LABEL,
  MIN_CALIBRATION_HITS,
  saveOffsets,
  type InputOffsets,
} from '../calibration';
import { TimingSession, type HitEvent } from '../engine';
import { INPUT_KINDS, type InputKind } from '../input';
import type { Metronome } from '../metronome';
import { el } from './dom';

/** Delay between pressing Start and the first count-in click. */
const LEAD_MS = 300;

interface Deps {
  /**
   * Creates/resumes audio (called synchronously inside the click gesture); resolves to the
   * session metronome once its clock runs, or null when audio is unavailable.
   */
  startAudio(): Promise<Metronome | null>;
  onOffsetsChange(offsets: InputOffsets): void;
  onRunningChange(running: boolean): void;
}

interface Run {
  session: TimingSession;
  metronome: Metronome;
  clickStart: number;
  beatMs: number;
  endMs: number;
  hits: Array<{ event: HitEvent; kind: InputKind }>;
}

/** Latency calibration: play along with 16 clicks; the median deviation becomes the input offset. */
export class CalibrationPanel {
  readonly element: HTMLElement;
  private readonly status = el('p', { class: 'calib-status' });
  private readonly count = el('div', { class: 'calib-count', 'aria-hidden': 'true' });
  private readonly result = el('div', { class: 'calib-result' });
  private readonly offsetList = el('ul', { class: 'calib-offsets' });
  private readonly startButton = el('button', { type: 'button', class: 'primary' }, 'Start calibration');
  /** On-screen pad inside the panel, so touch users can calibrate while the page behind is inert. */
  readonly tapButton = el('button', { type: 'button', class: 'tap calib-tap' }, 'TAP');
  private run: Run | null = null;
  /** Set while Start waits for audio to start; cancelling clears it. */
  private pendingStart: object | null = null;
  private rafId: number | null = null;
  private blocked = false;

  constructor(
    private offsets: InputOffsets,
    private readonly deps: Deps,
  ) {
    this.element = el(
      'div',
      { class: 'calibration' },
      el(
        'p',
        { class: 'hint' },
        `Play along with the clicks at ${CALIBRATION_CONFIG.bpm} BPM after a ${CALIBRATION_COUNT_IN_MEASURES}-measure count-in: ` +
          `${CALIBRATION_MEASURES * CALIBRATION_CONFIG.beatsPerMeasure} quarter notes. ` +
          'Use the input and sound you practice with (Space/TAP, or your kit with its drum sound). Save the result ' +
          'as that input’s offset, or type one in below.',
      ),
      el('div', { class: 'row' }, this.startButton, this.count),
      this.status,
      this.tapButton,
      this.result,
      el('h3', {}, 'Offsets'),
      el('p', { class: 'hint' }, 'Positive: your hits register late. Negative: you hit early. Hits are scored with this removed.'),
      this.offsetList,
    );
    this.startButton.addEventListener('click', () => void this.start());
    this.renderOffsets();
  }

  get running(): boolean {
    return this.run !== null || this.pendingStart !== null;
  }

  /**
   * Stops a run in progress, e.g. when the panel is put away. A finished result is kept, so
   * its Save prompt is still there when the panel is opened again.
   */
  reset(): void {
    if (!this.running) return;
    this.cancel();
    this.result.replaceChildren();
    this.status.textContent = '';
  }

  /** Disables starting a run (e.g. while a practice session is active). */
  setBlocked(blocked: boolean): void {
    this.blocked = blocked;
    this.startButton.disabled = blocked || this.running;
  }

  /** Raw (uncorrected) hit time. */
  hit(timeMs: number, kind: InputKind): void {
    if (!this.run) return;
    const event = this.run.session.hit(timeMs);
    if (event && event.measure < CALIBRATION_MEASURES) this.run.hits.push({ event, kind });
  }

  private async start(): Promise<void> {
    if (this.running || this.blocked) return;
    const audio = this.deps.startAudio();
    const token = {};
    this.pendingStart = token;
    this.result.replaceChildren();
    this.status.textContent = 'Starting audio…';
    this.startButton.disabled = true;
    this.deps.onRunningChange(true);
    const metronome = await audio;
    if (this.pendingStart !== token) return; // closed while audio was starting
    this.pendingStart = null;
    if (!metronome) {
      this.status.textContent = 'Audio couldn’t start — calibration needs the clicks. Try again.';
      this.startButton.disabled = this.blocked;
      this.deps.onRunningChange(false);
      return;
    }
    // The audio clock runs now: fix the grid from here, exactly as a session's count-in does.
    const session = new TimingSession(CALIBRATION_CONFIG);
    const beatMs = session.measureMs / CALIBRATION_CONFIG.beatsPerMeasure;
    const clickStart = performance.now() + LEAD_MS;
    const origin = clickStart + CALIBRATION_COUNT_IN_MEASURES * session.measureMs;
    session.start(origin);
    const totalBeats = (CALIBRATION_COUNT_IN_MEASURES + CALIBRATION_MEASURES) * CALIBRATION_CONFIG.beatsPerMeasure;
    metronome.start(clickStart, beatMs, CALIBRATION_CONFIG.beatsPerMeasure, [
      { fromBeat: 0, toBeat: totalBeats, every: 1 },
    ]);
    this.run = {
      session,
      metronome,
      clickStart,
      beatMs,
      // Listen until the last note's match window closes, half a beat after it.
      endMs: origin + CALIBRATION_MEASURES * session.measureMs - beatMs / 2,
      hits: [],
    };
    this.status.textContent = 'Get ready…';
    this.rafId = requestAnimationFrame(this.frame);
  }

  private readonly frame = (): void => {
    const run = this.run;
    if (!run) return;
    const now = performance.now();
    if (now >= run.endMs) {
      this.finish(run);
      return;
    }
    this.rafId = requestAnimationFrame(this.frame);
    const beat = Math.floor((now - run.clickStart) / run.beatMs);
    const countInBeats = CALIBRATION_COUNT_IN_MEASURES * CALIBRATION_CONFIG.beatsPerMeasure;
    if (beat < 0) return;
    this.count.textContent = String((beat % CALIBRATION_CONFIG.beatsPerMeasure) + 1);
    this.count.classList.toggle('counting', beat < countInBeats);
    const total = CALIBRATION_MEASURES * CALIBRATION_CONFIG.beatsPerMeasure;
    this.status.textContent =
      beat < countInBeats
        ? 'Count-in… start playing on the next "1".'
        : `Play along: beat ${Math.min(beat - countInBeats + 1, total)} / ${total}`;
  };

  private cancel(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (!this.running) return;
    this.run?.metronome.stop();
    this.run = null;
    this.pendingStart = null;
    this.count.textContent = '';
    this.startButton.disabled = this.blocked;
    this.deps.onRunningChange(false);
  }

  private finish(run: Run): void {
    this.cancel();
    const kind = dominantKind(run.hits.map((h) => h.kind));
    const outcome = kind ? computeOffset(run.hits.filter((h) => h.kind === kind).map((h) => h.event)) : null;
    if (!kind || !outcome?.ok) {
      this.status.textContent = `Not enough hits, try again (need at least ${MIN_CALIBRATION_HITS} near the clicks, got ${outcome?.used ?? 0}).`;
      return;
    }
    this.status.textContent = `Done — ${outcome.used} hits from ${INPUT_KIND_LABEL[kind]}.`;
    const measured = outcome.offsetMs;
    const verdict = el(
      'p',
      { class: 'calib-verdict' },
      measured === 0 ? 'Your hits landed right on the beat.' : `Your hits landed on average ${describeOffset(measured)}.`,
    );
    if (measured === this.offsets[kind]) {
      this.result.replaceChildren(verdict, el('p', { class: 'hint' }, 'That matches your saved offset.'));
      return;
    }
    const save = el('button', { type: 'button', class: 'primary' }, measured === 0 ? 'Clear saved offset' : 'Save as offset');
    const discard = el('button', { type: 'button' }, 'Discard');
    save.addEventListener('click', () => {
      this.updateOffsets({ ...this.offsets, [kind]: measured });
      this.result.replaceChildren(el('p', {}, `Saved: ${INPUT_KIND_LABEL[kind]} sessions are now scored with this offset.`));
    });
    discard.addEventListener('click', () => this.result.replaceChildren());
    this.result.replaceChildren(
      verdict,
      el(
        'p',
        { class: 'hint' },
        'Saving it scores your sessions from now on relative to this — whether it’s input lag, your drum sound’s ' +
          'delay, or a habit. Each session remembers the offset it was scored with.',
      ),
      el('div', { class: 'row' }, save, discard),
    );
  }

  private updateOffsets(next: InputOffsets): void {
    this.offsets = next;
    saveOffsets(next);
    this.deps.onOffsetsChange(next);
    this.renderOffsets();
  }

  /** One editable offset per input kind; a change applies to sessions started from then on. */
  private renderOffsets(): void {
    this.offsetList.replaceChildren(
      ...INPUT_KINDS.map((kind) => {
        const value = this.offsets[kind];
        const input = el('input', {
          type: 'number',
          step: '1',
          min: String(-CALIBRATION_WINDOW_MS),
          max: String(CALIBRATION_WINDOW_MS),
          'aria-label': `${INPUT_KIND_LABEL[kind]} offset in ms`,
        });
        input.value = String(value);
        input.addEventListener('change', () => {
          const next = Math.round(input.valueAsNumber);
          if (!Number.isFinite(next) || Math.abs(next) > CALIBRATION_WINDOW_MS) {
            input.value = String(this.offsets[kind]);
            return;
          }
          this.updateOffsets({ ...this.offsets, [kind]: next });
        });
        const reset = el('button', { type: 'button', class: 'ghost' }, 'Reset');
        reset.disabled = value === 0;
        reset.addEventListener('click', () => this.updateOffsets({ ...this.offsets, [kind]: 0 }));
        return el(
          'li',
          {},
          el('span', { class: 'calib-kind' }, INPUT_KIND_LABEL[kind]),
          input,
          el('span', {}, 'ms'),
          el('span', { class: 'calib-meaning' }, value === 0 ? 'none' : `you hit ${describeOffset(value)}`),
          reset,
        );
      }),
    );
  }
}
