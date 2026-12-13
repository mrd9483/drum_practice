import { formatPercent } from '../format';
import type { Best, GroupBests, LadderAttempt, LadderRow } from '../progress';
import { el } from './dom';

/** A pattern table cell with each drum's line ("… | hi-hat … | kick …") on its own row. */
export function patternCell(pattern: string, attrs: Record<string, string> = {}): HTMLTableCellElement {
  return el('td', { ...attrs, class: 'pattern' }, ...pattern.split(' | ').map((part) => el('span', { class: 'pattern-part' }, part)));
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
      bestCell(r.evennessPct, formatPercent),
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
