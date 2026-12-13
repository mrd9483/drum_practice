import {
  DRUM_NAME,
  DRUMS,
  MAX_VELOCITY,
  MIN_HITS_FOR_VERDICT,
  drumOf,
  evennessPct,
  type Drum,
  type IntensitySample,
} from '../analysis';
import type { HitEvent, HitResult } from '../engine';
import { describeHit, formatClock, formatPercent, formatSignedMs, RESULT_LABEL } from '../format';
import { el } from './dom';

export interface LiveCounts {
  perfect: number;
  early: number;
  late: number;
  extra: number;
  missed: number;
}

const MAX_RECENT = 48;
/** Popups kept on screen; older ones are faded out early so fast patterns stay readable. */
const MAX_POPUPS = 3;
/** Max random start offset of a popup from its lane centre (px), so repeats don't stack exactly. */
const POPUP_JITTER_X = 40;
const POPUP_JITTER_Y = 14;
const POPUP_WORD: Record<HitResult | 'missed', string> = {
  perfect: 'Perfect!',
  early: 'Early!',
  late: 'Late!',
  extra: 'Extra',
  missed: 'Missed!',
};
const COUNT_KEYS: Array<{ key: keyof LiveCounts; label: string; cls: string }> = [
  { key: 'perfect', label: RESULT_LABEL.perfect, cls: 'perfect' },
  { key: 'early', label: RESULT_LABEL.early, cls: 'early' },
  { key: 'late', label: RESULT_LABEL.late, cls: 'late' },
  { key: 'missed', label: 'Missed', cls: 'missed' },
  { key: 'extra', label: RESULT_LABEL.extra, cls: 'extra' },
];

/** Running session display: status, measure, last hit, counters and a recent-hits strip. */
export class LiveView {
  readonly element: HTMLElement;
  private readonly status = el('div', { class: 'status' });
  private readonly measure = el('div', { class: 'measure' });
  private readonly countdown = el('div', { class: 'countdown', 'aria-label': 'Time remaining' });
  private readonly notice = el('div', { class: 'metronome-notice', 'aria-live': 'polite' });
  private readonly offset = el('div', { class: 'live-offset' });
  private readonly lastHit = el('div', { class: 'last-hit' });
  private readonly recent = el('ol', { class: 'recent', 'aria-label': 'Recent hits' });
  private readonly countIn = el('div', { class: 'count-in', 'aria-live': 'off', hidden: '' });
  /** Large judgement words that pop up over the page, rise and fade (decorative; counters carry the data). */
  private readonly popups = el('div', { class: 'hit-popups', 'aria-hidden': 'true' });
  /** Last hit's intensity and the running evenness; shown once a MIDI hit carries a velocity. */
  private readonly intensityFill = el('div', { class: 'intensity-fill' });
  private readonly intensityValue = el('span', { class: 'intensity-value' });
  private readonly evenness = el('span', { class: 'intensity-evenness' });
  private readonly intensity = el(
    'div',
    { class: 'live-intensity', hidden: '' },
    el('span', {}, 'Intensity'),
    el('div', { class: 'intensity-meter' }, this.intensityFill),
    this.intensityValue,
    this.evenness,
  );
  /** Intensities of this session's non-extra hits per drum, for the running evenness of each. */
  private samples: Partial<Record<Drum, IntensitySample[]>> = {};
  private readonly countEls = new Map<keyof LiveCounts, HTMLElement>();

  constructor() {
    const counters = el('div', { class: 'counters' });
    for (const { key, label, cls } of COUNT_KEYS) {
      const value = el('strong', {}, '0');
      this.countEls.set(key, value);
      counters.append(el('div', { class: `counter ${cls}` }, value, el('span', {}, label)));
    }
    this.element = el(
      'div',
      { class: 'live' },
      el('div', { class: 'live-top' }, this.status, this.measure, this.countdown),
      this.notice,
      this.offset,
      this.countIn,
      this.lastHit,
      this.intensity,
      counters,
      this.recent,
      this.popups,
    );
    this.reset('Press Start to begin.');
  }

  reset(status: string): void {
    this.setStatus(status);
    this.setMeasure(null);
    this.setCountdown(null);
    this.setNotice(null);
    this.setOffset(null);
    this.setCountIn(null, 0);
    this.lastHit.textContent = '—';
    this.lastHit.className = 'last-hit';
    this.recent.replaceChildren();
    this.clearPopups();
    this.samples = {};
    this.intensity.hidden = true;
    this.setCounts({ perfect: 0, early: 0, late: 0, extra: 0, missed: 0 });
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  /** 1-based measure, shown as "Measure N / M" when the session has a fixed length `total`. */
  setMeasure(measure: number | null, total: number | null = null): void {
    const text = measure === null ? '' : total === null ? `Measure ${measure}` : `Measure ${measure} / ${total}`;
    if (this.measure.textContent !== text) this.measure.textContent = text;
  }

  /** Time left in a fixed-length session (m:ss); null hides it. */
  setCountdown(remainingMs: number | null): void {
    const text = remainingMs === null ? '' : formatClock(remainingMs);
    if (this.countdown.textContent !== text) this.countdown.textContent = text;
  }

  /** Metronome drop-out notice, e.g. "Metronome fading — off in 2 measures"; null hides it. */
  setNotice(text: string | null): void {
    const content = text ?? '';
    if (this.notice.textContent !== content) this.notice.textContent = content;
  }

  /** The input offset being applied, e.g. "keyboard −18 ms" or "none"; null hides it. */
  setOffset(text: string | null): void {
    const content = text === null ? '' : `Offset: ${text}`;
    if (this.offset.textContent !== content) this.offset.textContent = content;
  }

  /**
   * Visual count during the count-in: beats 1..beatsPerMeasure with `beat` (0-based)
   * highlighted; null hides it.
   */
  setCountIn(beat: number | null, beatsPerMeasure: number): void {
    if (beat === null) {
      this.countIn.hidden = true;
      return;
    }
    if (this.countIn.childElementCount !== beatsPerMeasure) {
      this.countIn.replaceChildren(
        ...Array.from({ length: beatsPerMeasure }, (_, i) => el('span', {}, String(i + 1))),
      );
    }
    this.countIn.hidden = false;
    Array.from(this.countIn.children).forEach((node, i) => node.classList.toggle('on', i === beat));
  }

  setCounts(counts: LiveCounts): void {
    for (const [key, node] of this.countEls) {
      const text = String(counts[key]);
      if (node.textContent !== text) node.textContent = text;
    }
  }

  /** `accent`: the hit's note is accented in the pattern. */
  showHit(e: HitEvent, accent: boolean): void {
    this.lastHit.textContent = describeHit(e);
    this.lastHit.className = `last-hit ${e.result}`;
    const v = e.velocity;
    const chip = el(
      'li',
      {
        class: `chip ${e.result}${v === undefined ? '' : ' has-v'}`,
        title:
          `${RESULT_LABEL[e.result]} — measure ${e.measure + 1}${accent ? ', accent' : ''}` +
          `${v === undefined ? '' : `, intensity ${v}`}`,
      },
      chipText(e.result, e.deviationMs),
    );
    if (v !== undefined) chip.style.setProperty('--v', String(v / MAX_VELOCITY));
    this.recent.prepend(chip);
    while (this.recent.childElementCount > MAX_RECENT) this.recent.lastElementChild?.remove();
    if (v !== undefined) this.showIntensity(drumOf(e), v, accent, e.result !== 'extra');
    this.popup(e.result, e.result === 'extra' ? null : formatSignedMs(e.deviationMs), v);
  }

  /**
   * Last hit's intensity, and each drum's running evenness once it has enough hits (drums are
   * scored apart: a pedal or a hi-hat sits at a different level from the snare). `counted`:
   * false for extras (flams, doubles), which don't count toward evenness.
   */
  private showIntensity(drum: Drum, velocity: number, accent: boolean, counted: boolean): void {
    if (counted) (this.samples[drum] ??= []).push({ velocity, accent });
    this.intensity.hidden = false;
    this.intensityFill.style.width = `${(velocity / MAX_VELOCITY) * 100}%`;
    this.intensityValue.textContent = accent ? `${velocity} >` : String(velocity);
    const played = DRUMS.filter((d) => this.samples[d]);
    const scores = played
      .filter((d) => (this.samples[d] as IntensitySample[]).length >= MIN_HITS_FOR_VERDICT)
      .map((d) => {
        const value = formatPercent(evennessPct(this.samples[d] as IntensitySample[]));
        return played.length === 1 ? value : `${DRUM_NAME[d]} ${value}`;
      });
    this.evenness.textContent = scores.length === 0 ? '' : `Evenness ${scores.join(' · ')}`;
  }

  /** Removes popups still on screen, e.g. when the session ends so they don't cover the results. */
  clearPopups(): void {
    this.popups.replaceChildren();
  }

  /** Pops "Missed!" for a note whose window passed without a hit. */
  showMiss(): void {
    this.popup('missed', null);
  }

  /**
   * Hits and misses use separate lanes (misses sit below) and only dim older popups in their
   * own lane: without a fixed length, a skipped first note of a measure is only known once the
   * next hit lands, so its "Missed!" arrives together with that hit's popup.
   * `velocity` (MIDI hits): harder hits pop up bigger.
   */
  private popup(kind: HitResult | 'missed', detail: string | null, velocity?: number): void {
    const body = el('div', { class: 'hit-pop-body' }, el('span', { class: 'hit-pop-word' }, POPUP_WORD[kind]));
    if (detail !== null) body.append(el('span', { class: 'hit-pop-detail' }, detail));
    const pop = el('div', { class: `hit-pop ${kind}` }, body);
    // The outer element isn't animated, so this offset composes with the inner pop/rise animation.
    const dx = Math.round((Math.random() * 2 - 1) * POPUP_JITTER_X);
    const dy = Math.round((Math.random() * 2 - 1) * POPUP_JITTER_Y);
    pop.style.transform = `translate(${dx}px, ${dy}px)`;
    if (velocity !== undefined) pop.style.setProperty('--size', String(0.8 + 0.35 * (velocity / MAX_VELOCITY)));
    body.addEventListener('animationend', () => pop.remove());
    const missLane = kind === 'missed';
    for (const older of this.popups.children) {
      if (older.classList.contains('missed') === missLane) older.classList.add('superseded');
    }
    this.popups.append(pop);
    while (this.popups.childElementCount > MAX_POPUPS) this.popups.firstElementChild?.remove();
  }
}

function chipText(result: HitResult, deviationMs: number): string {
  return result === 'extra' ? 'extra' : formatSignedMs(deviationMs);
}
