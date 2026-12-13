import { DRUM_NAME, DRUMS, type Drum } from '../analysis';
import { formatPercent } from '../format';
import { describePattern } from '../notation/describe';
import type { Best, GroupBests, LadderAttempt, LadderRow } from '../progress';
import { el } from './dom';

/**
 * An evenness table cell, one row per drum ("Hi-hat 85.0%"); just the value when the snare
 * is the only drum scored, "—" when none was. Bests show when each was set on hover.
 */
export function evennessCell(values: Partial<Record<Drum, number | Best>>): HTMLTableCellElement {
  const drums = DRUMS.filter((d) => values[d] !== undefined);
  const cell = el('td', { class: 'num evenness', title: 'Hit intensity evenness per drum (MIDI sessions only)' });
  if (drums.length === 0) {
    cell.append('—');
    return cell;
  }
  for (const drum of drums) {
    const v = values[drum] as number | Best;
    const value = typeof v === 'number' ? v : v.value;
    const label = drums.length === 1 && drum === 'snare' ? '' : `${DRUM_NAME[drum]} `;
    cell.append(
      el(
        'span',
        { class: 'pattern-part', ...(typeof v === 'number' ? {} : { title: `Set ${when(v.date)}` }) },
        `${label}${formatPercent(value)}`,
      ),
    );
  }
  return cell;
}

/** A pattern table cell in plain words, each drum on its own row ("Hi-hat 8ths", "Snare 2, 4"). */
export function patternCell(pattern: string, attrs: Record<string, string> = {}): HTMLTableCellElement {
  return el('td', { ...attrs, class: 'pattern' }, ...describePattern(pattern).map((line) => el('span', { class: 'pattern-part' }, line)));
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const when = (iso: string): string => day.format(new Date(iso));

function bestCell(best: Best | null, text: (v: number) => string): HTMLElement {
  if (best === null) return el('td', { class: 'num' }, '—');
  return el('td', { class: 'num', title: `Set ${when(best.date)}` }, text(best.value), el('span', { class: 'when' }, when(best.date)));
}

/** Personal bests per pattern + tempo; clicking a row shows that group's sessions. */
export function renderBests(rows: readonly GroupBests[], onSelect: (groupKey: string) => void): HTMLElement {
  if (rows.length === 0) {
    return el('p', { class: 'hint' }, 'Finish a session of at least 16 notes to set your first bests.');
  }
  const body = el('tbody');
  for (const r of rows) {
    const row = el(
      'tr',
      { class: 'selectable', tabindex: '0', title: 'Show these sessions in the history below' },
      patternCell(r.pattern),
      el('td', { class: 'num' }, String(r.bpm)),
      el('td', { class: 'num' }, String(r.sessions)),
      bestCell(r.perfectPct, formatPercent),
      bestCell(r.meanDeviationMs, (v) => `${v.toFixed(1)} ms`),
      evennessCell(r.evenness),
    );
    const select = (): void => onSelect(r.key);
    row.addEventListener('click', select);
    row.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      select();
    });
    body.append(row);
  }
  const head = el(
    'tr',
    {},
    ...['Pattern', 'BPM', 'Sessions', 'Best perfect', 'Lowest mean |dev|', 'Best evenness'].map((h) => el('th', {}, h)),
  );
  return el('div', { class: 'table-wrap' }, el('table', { class: 'bests' }, el('thead', {}, head), body));
}

const attemptText = (a: LadderAttempt): string => `${a.bpm} BPM · ${formatPercent(a.perfectPct)}`;

/** Fastest tempo per pattern at or above the threshold, and the closest attempt above it. */
export function renderLadder(rows: readonly LadderRow[], thresholdPct: number): HTMLElement {
  if (rows.length === 0) return el('p', { class: 'hint' }, 'No completed sessions yet.');
  const body = el('tbody');
  for (const r of rows) {
    body.append(
      el(
        'tr',
        {},
        patternCell(r.pattern),
        r.highest
          ? el('td', { class: 'num ladder-top' }, `${r.highest.bpm} BPM`, el('span', { class: 'when' }, when(r.highest.date)))
          : el('td', { class: 'num' }, `not yet ${thresholdPct}%`),
        r.next
          ? el('td', { class: 'num' }, attemptText(r.next), el('span', { class: 'when' }, when(r.next.date)))
          : el('td', { class: 'num' }, '—'),
        el('td', { class: 'num' }, String(r.sessions)),
      ),
    );
  }
  const head = el(
    'tr',
    {},
    ...['Pattern', `Fastest at ≥ ${thresholdPct}% perfect`, 'Best attempt faster', 'Sessions'].map((h) => el('th', {}, h)),
  );
  return el('div', { class: 'table-wrap' }, el('table', { class: 'ladder' }, el('thead', {}, head), body));
}
