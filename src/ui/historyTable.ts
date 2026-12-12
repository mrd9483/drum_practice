import { subdivisionLabel } from '../config';
import { entryOffset, type HistoryEntry } from '../history';
import { formatAppliedOffset, formatPercent } from '../format';
import { progressChart } from './chart';
import { el } from './dom';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Progress chart plus history table, newest first (entries are expected pre-sorted). Rows open `onSelect`. */
export function renderHistory(
  entries: readonly HistoryEntry[],
  onSelect: (entry: HistoryEntry) => void,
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
      'Measures',
      'Mean |dev|',
      'Evenness',
      'Offset',
    ].map((h) => el('th', {}, h)),
  );
  const body = el('tbody');
  for (const e of entries) {
    const sub = subdivisionLabel(e.subdivision);
    const applied = entryOffset(e);
    const row = el(
      'tr',
      {
        class: 'selectable',
        tabindex: '0',
        title: e.trace ? 'Show this session’s timing chart' : 'Show this session’s results',
      },
      el('td', {}, dateFormat.format(new Date(e.date)), e.endedEarly ? ' (stopped)' : ''),
      el('td', { class: 'num' }, String(e.bpm)),
      el('td', { class: 'pattern', title: `${e.beatsPerMeasure} beats, ${sub}` }, e.pattern),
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
      el('td', { class: 'num' }, String(e.measuresPlayed)),
      el('td', { class: 'num' }, `${e.meanAbsDeviationMs.toFixed(1)} ms`),
      el(
        'td',
        { class: 'num', title: 'Hit intensity evenness (MIDI sessions only)' },
        e.evennessPct === undefined ? '—' : formatPercent(e.evennessPct),
      ),
      el('td', {}, applied ? formatAppliedOffset(applied) : '—'),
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
  }
  return el(
    'div',
    {},
    progressChart(entries),
    el('p', { class: 'hint' }, 'Click a session to see its results and timing chart.'),
    el('div', { class: 'table-wrap' }, el('table', {}, el('thead', {}, head), body)),
  );
}
