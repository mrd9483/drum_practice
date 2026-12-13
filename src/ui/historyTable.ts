import { subdivisionLabel } from '../config';
import type { AppliedOffset } from '../calibration';
import { entryOffset, type HistoryEntry } from '../history';
import { formatAppliedOffset, formatPercent } from '../format';
import { progressChart } from './chart';
import { patternCell } from './progressViews';
import { el } from './dom';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const TRASH_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v4.5M9.2 6.5v4.5"/></svg>';

/** A small marker that shows `tip` in a popup on hover (or when its row has keyboard focus). */
function tipBadge(cls: string, symbol: string, tip: string): HTMLElement {
  return el(
    'span',
    { class: `tip ${cls}`, 'data-tip': tip },
    el('span', { 'aria-hidden': 'true' }, symbol),
    el('span', { class: 'visually-hidden' }, tip),
  );
}

const sameOffset = (a: AppliedOffset, b: AppliedOffset): boolean =>
  a.kind === b.kind && Math.round(a.offsetMs) === Math.round(b.offsetMs);

/** Offset cell; marked when it differs from the session before (`older`), since scores can shift with it. */
function offsetCell(applied: AppliedOffset | null, older: AppliedOffset | null): HTMLElement {
  if (!applied) return el('td', { class: 'offset' }, '—');
  const cell = el('td', { class: 'offset' }, formatAppliedOffset(applied));
  if (older && !sameOffset(applied, older)) {
    cell.classList.add('changed');
    cell.append(' ', tipBadge('offset-change', '↕', `Offset changed from ${formatAppliedOffset(older)} — scores may shift`));
  }
  return cell;
}

/**
 * Progress chart plus history table, newest first (entries are expected pre-sorted). Rows open
 * `onSelect`; each row's delete button calls `onDelete`.
 */
export function renderHistory(
  entries: readonly HistoryEntry[],
  onSelect: (entry: HistoryEntry) => void,
  onDelete: (entry: HistoryEntry) => void,
): HTMLElement {
  if (entries.length === 0) return el('p', { class: 'hint' }, 'No sessions yet.');
  const head = el(
    'tr',
    {},
    ...[
      'Date',
      'BPM',
      'Pattern',
      'Length',
      'Perfect',
      'Too fast',
      'Too slow',
      'Missed',
      'Extra',
      'Mean |dev|',
      'Evenness',
      'Offset',
    ].map((h) => el('th', {}, h)),
    el('th', {}, el('span', { class: 'visually-hidden' }, 'Delete')),
  );
  const body = el('tbody');
  const offsets = entries.map(entryOffset);
  entries.forEach((e, i) => {
    const sub = subdivisionLabel(e.subdivision);
    const when = dateFormat.format(new Date(e.date));
    const remove = el('button', { type: 'button', class: 'icon-button', title: 'Delete session', 'aria-label': `Delete session from ${when}` });
    remove.innerHTML = TRASH_ICON;
    remove.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onDelete(e);
    });
    remove.addEventListener('keydown', (ev) => ev.stopPropagation());
    const row = el(
      'tr',
      { class: 'selectable', tabindex: '0' },
      el(
        'td',
        { class: 'date' },
        when,
        ...(e.endedEarly ? [' ', tipBadge('stopped', '⚠', 'Stopped early — results cover only what was played')] : []),
      ),
      el('td', { class: 'num' }, String(e.bpm)),
      patternCell(e.pattern, { title: `${e.beatsPerMeasure} beats, ${sub}` }),
      el(
        'td',
        e.lengthMeasures === undefined ? {} : { title: `${e.lengthMeasures} measures` },
        e.lengthLabel ?? (e.lengthMeasures === undefined ? '—' : `${e.lengthMeasures} measures`),
        e.dropMeasure === undefined ? '' : ' · drop-out',
      ),
      el('td', { class: 'num perfect' }, formatPercent(e.percent.perfect)),
      el('td', { class: 'num early' }, formatPercent(e.percent.early)),
      el('td', { class: 'num late' }, formatPercent(e.percent.late)),
      el('td', { class: 'num missed' }, formatPercent(e.percent.missed)),
      el('td', { class: 'num' }, String(e.extra)),
      el('td', { class: 'num' }, `${e.meanAbsDeviationMs.toFixed(1)} ms`),
      el(
        'td',
        { class: 'num', title: 'Hit intensity evenness (MIDI sessions only)' },
        e.evennessPct === undefined ? '—' : formatPercent(e.evennessPct),
      ),
      offsetCell(offsets[i], offsets[i + 1] ?? null),
      el('td', { class: 'actions' }, remove),
    );
    const select = (): void => {
      for (const r of body.querySelectorAll('tr.selected')) r.classList.remove('selected');
      row.classList.add('selected');
      onSelect(e);
    };
    row.addEventListener('click', select);
    row.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      select();
    });
    body.append(row);
  });
  return el(
    'div',
    {},
    progressChart(entries),
    el('p', { class: 'hint' }, 'Pick a session to see its full results and timing chart.'),
    el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, head), body)),
  );
}
