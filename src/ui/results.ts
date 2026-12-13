import {
  INTENSITY_VERDICT_LABEL,
  MAX_VELOCITY,
  VERDICT_LABEL,
  analyzeDrift,
  analyzeKitIntensity,
  compareKick,
  DRUM_NAME,
  DRUMS,
  splitAtDrop,
  type DriftAnalysis,
  type Dropout,
  type GroupIntensity,
  type Drum,
  type IntensityAnalysis,
  type KickComparison,
  type PartStats,
  type SessionTrace,
} from '../analysis';
import type { Summary } from '../engine';
import { entryOffset, entryTrace, type HistoryEntry } from '../history';
import { formatAppliedOffset, formatPercent, formatSignedMs } from '../format';
import { describePattern, parsePattern } from '../notation/describe';
import { toKitSteps } from '../notation/pattern';
import { StaffView, lineStaffItems, mergedHandsItems } from '../notation/staff';
import { chartLegend, deviationChart, intensityChart, measureStrip } from './chart';
import { el } from './dom';

/** Counts shared by a live Summary and a stored HistoryEntry. */
type ResultCounts = Pick<
  Summary,
  'totalExpected' | 'perfect' | 'early' | 'late' | 'missed' | 'extra' | 'percent' | 'measuresPlayed' | 'meanAbsDeviationMs'
>;

const historyDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Compact scorecard for a session that just ended: perfect %, the result bars and a stats line;
 * `kick`: the kick-vs-hands comparison when the pattern had a kick line.
 */
export function renderResultSummary(counts: ResultCounts, endedEarly: boolean, kick: KickComparison | null = null): HTMLElement {
  return el(
    'div',
    { class: 'result-summary' },
    el(
      'div',
      { class: 'score' },
      el('strong', {}, formatPercent(counts.percent.perfect)),
      el('span', {}, endedEarly ? 'perfect · stopped early' : 'perfect'),
    ),
    el(
      'div',
      { class: 'score-detail' },
      resultBars(counts),
      el(
        'p',
        { class: 'hint' },
        `${counts.totalExpected} notes · ${Math.round(counts.meanAbsDeviationMs)} ms off on average · ` +
          `${counts.extra} extra hit${counts.extra === 1 ? '' : 's'}`,
      ),
      ...(kick ? [el('p', { class: 'hint kick-summary' }, kickVerdict(kick))] : []),
    ),
  );
}

/** Results card for a saved session; the timing chart appears only if per-hit data was kept. */
export function renderHistoryResults(entry: HistoryEntry): HTMLElement {
  const date = historyDate.format(new Date(entry.date));
  const applied = entryOffset(entry);
  return resultsCard(
    `Session from ${date} — ${entry.bpm} BPM` +
      `${entry.lengthLabel ? `, ${entry.lengthLabel}` : ''}${entry.endedEarly ? ' (stopped)' : ''}`,
    applied ? formatAppliedOffset(applied) : 'not recorded',
    entry,
    entryTrace(entry),
    entry.dropMeasure === undefined ? null : { dropMeasure: entry.dropMeasure, returnMeasure: entry.returnMeasure ?? null },
    patternBlock(entry),
  );
}

/** The session's pattern in plain words, drawn as a staff when its text can be read back. */
function patternBlock(entry: HistoryEntry): HTMLElement {
  const words = el('p', { class: 'hint' }, describePattern(entry.pattern).join(' · '));
  const parsed = parsePattern(entry.pattern);
  if (!parsed) return el('div', { class: 'session-pattern' }, words);
  const { lines, beats } = parsed;
  const grid = toKitSteps(lines, beats);
  const staff = new StaffView(() => {});
  staff.setDisabled(true);
  staff.render(
    grid.hihatSteps.some(Boolean) ? mergedHandsItems(grid) : lineStaffItems(lines.snare, beats, 'snare'),
    grid.kickSteps.some(Boolean) ? lineStaffItems(lines.kick, beats, 'kick') : null,
    beats,
  );
  return el('div', { class: 'session-pattern' }, staff.element, words);
}

function resultBars(counts: ResultCounts): HTMLElement {
  const rows: Array<[string, string, number, number]> = [
    ['perfect', 'Perfect', counts.perfect, counts.percent.perfect],
    ['early', 'Too fast', counts.early, counts.percent.early],
    ['late', 'Too slow', counts.late, counts.percent.late],
    ['missed', 'Missed', counts.missed, counts.percent.missed],
  ];
  const bars = el('div', { class: 'result-rows' });
  for (const [cls, label, count, pct] of rows) {
    const fill = el('div', { class: `bar-fill ${cls}` });
    fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    bars.append(
      el(
        'div',
        { class: `result-row ${cls}` },
        el('span', { class: 'label' }, label),
        el('div', { class: 'bar' }, fill),
        el('span', { class: 'pct' }, formatPercent(pct)),
        el('span', { class: 'count' }, `${count} / ${counts.totalExpected}`),
      ),
    );
  }
  return bars;
}

/** `offset`: the applied input offset as text, shown under the heading, then the pattern. */
function resultsCard(
  heading: string,
  offset: string,
  counts: ResultCounts,
  trace: SessionTrace | null,
  dropout: Dropout | null,
  pattern: HTMLElement,
): HTMLElement {
  const bars = resultBars(counts);
  const stats = el(
    'dl',
    { class: 'stats' },
    el('dt', {}, 'Extra hits'),
    el('dd', {}, String(counts.extra)),
    el('dt', {}, 'Measures played'),
    el('dd', {}, String(counts.measuresPlayed)),
    el('dt', {}, 'Mean |deviation|'),
    el('dd', {}, `${counts.meanAbsDeviationMs.toFixed(1)} ms`),
  );
  return el(
    'div',
    { class: 'results' },
    el('h3', {}, heading),
    el('p', { class: 'results-offset' }, `Offset: ${offset}`),
    pattern,
    bars,
    stats,
    trace
      ? timingAnalysis(trace, dropout)
      : el('p', { class: 'hint' }, 'No per-hit timing data was saved for this session.'),
  );
}

function driftDetails(drift: DriftAnalysis): string {
  const details: string[] = [];
  if (drift.firstThirdMeanMs !== null && drift.lastThirdMeanMs !== null && drift.differenceMs !== null) {
    details.push(
      `First third avg ${formatSignedMs(drift.firstThirdMeanMs)} → last third avg ${formatSignedMs(drift.lastThirdMeanMs)} ` +
        `(change ${formatSignedMs(drift.differenceMs)}; steady within ±${Math.round(drift.thresholdMs)} ms)`,
    );
  }
  if (drift.slopeMsPerMeasure !== null) {
    const slope = drift.slopeMsPerMeasure;
    details.push(`Trend ${slope >= 0 ? '+' : '−'}${Math.abs(slope).toFixed(1)} ms per measure`);
  }
  details.push(`${drift.scoredHits} scored hit${drift.scoredHits === 1 ? '' : 's'}`);
  return details.join(' · ');
}

/** With- vs without-metronome (and click-back) results of a drop-out session, plus drift once the clicks stopped. */
function dropoutSplit(trace: SessionTrace, dropout: Dropout): HTMLElement {
  const split = splitAtDrop(trace, dropout);
  const { dropMeasure, returnMeasure } = dropout;
  const parts = [split.withMetronome, split.withoutMetronome, ...(split.clickBack ? [split.clickBack] : [])];
  const headers = [
    `With metronome (measures 1–${dropMeasure})`,
    returnMeasure === null
      ? `Without (from measure ${dropMeasure + 1})`
      : `Without (measures ${dropMeasure + 1}–${returnMeasure})`,
    ...(returnMeasure === null ? [] : [`Click back (from measure ${returnMeasure + 1})`]),
  ];
  const count = (pct: number, n: number, p: PartStats): string => `${formatPercent(pct)} (${n} / ${p.totalExpected})`;
  const rows: Array<[string, string, (p: PartStats) => string]> = [
    ['perfect', 'Perfect', (p) => count(p.percent.perfect, p.perfect, p)],
    ['early', 'Too fast', (p) => count(p.percent.early, p.early, p)],
    ['late', 'Too slow', (p) => count(p.percent.late, p.late, p)],
    ['missed', 'Missed', (p) => count(p.percent.missed, p.missed, p)],
    ['', 'Mean |deviation|', (p) => `${p.meanAbsDeviationMs.toFixed(1)} ms`],
  ];
  const drift = split.withoutDrift;
  return el(
    'div',
    { class: 'dropout-split' },
    el('h4', {}, 'With vs without the metronome'),
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, ''),
          ...headers.map((h) => el('th', {}, h)),
        ),
      ),
      el(
        'tbody',
        {},
        ...rows.map(([cls, label, cell]) =>
          el('tr', {}, el('th', {}, label), ...parts.map((p) => el('td', { class: `num ${cls}` }, cell(p)))),
        ),
      ),
    ),
    el(
      'p',
      { class: `drift-verdict ${drift.verdict}` },
      'Without the metronome: ',
      el('strong', {}, VERDICT_LABEL[drift.verdict]),
    ),
    el('p', { class: 'drift-details' }, driftDetails(drift)),
  );
}

function intensityDetails(a: IntensityAnalysis): string {
  const signedPct = (v: number): string => {
    const r = Math.round(v);
    return `${r >= 0 ? '+' : '−'}${Math.abs(r)}%`;
  };
  const avg = (g: GroupIntensity): string => `${Math.round(g.mean)} ± ${Math.round(g.spread)}`;
  const trend = (g: GroupIntensity): string =>
    g.trend ? `${signedPct(g.trend.firstThirdPct)} → ${signedPct(g.trend.lastThirdPct)}` : 'too few hits';
  const details: string[] = [];
  const steady = `steady within ±${Math.round(a.thresholdPct)}%`;
  if (a.accents && a.others) {
    const contrast = (a.accents.mean / a.others.mean - 1) * 100;
    details.push(
      `Accents avg ${avg(a.accents)} · other notes avg ${avg(a.others)} (of ${MAX_VELOCITY}) · ` +
        `accents ${Math.abs(Math.round(contrast))}% ${contrast >= 0 ? 'louder' : 'softer'}`,
      `First third → last third: accents ${trend(a.accents)}, other notes ${trend(a.others)} (${steady})`,
    );
  } else {
    const only = (a.accents ?? a.others) as GroupIntensity;
    details.push(`${a.accents ? 'Accents avg' : 'Average'} ${avg(only)} (of ${MAX_VELOCITY})`);
    if (only.trend) details.push(`First third → last third: ${trend(only)} vs your average (${steady})`);
  }
  details.push(`${a.hits} hit${a.hits === 1 ? '' : 's'}${a.accents ? `, ${a.accents.hits} accented` : ''}`);
  return details.join(' · ');
}

/**
 * Evenness and trend of MIDI hit intensity, per drum (each against its own average), with a
 * per-hit chart of every drum aligned under the timing chart.
 */
function intensitySection(
  trace: SessionTrace,
  analyses: Partial<Record<Drum, IntensityAnalysis>>,
  dropout: Dropout | null,
): HTMLElement[] {
  const drums = DRUMS.filter((d) => analyses[d]);
  const kit = drums.length > 1;
  const perDrum = drums.flatMap((drum) => {
    const a = analyses[drum] as IntensityAnalysis;
    const score = a.evennessPct === null ? 'Intensity' : `Evenness ${formatPercent(a.evennessPct)}`;
    return [
      el(
        'p',
        { class: `intensity-verdict ${a.verdict}` },
        el('strong', {}, kit ? `${DRUM_NAME[drum]}: ${score.charAt(0).toLowerCase()}${score.slice(1)}` : score),
        ` — ${a.verdictGroup && a.verdict !== 'steady' ? (a.verdictGroup === 'accents' ? 'accents ' : 'other notes ') : ''}` +
          INTENSITY_VERDICT_LABEL[a.verdict],
      ),
      el('p', { class: 'drift-details' }, intensityDetails(a)),
    ];
  });
  const notes = [
    ...(kit ? ['Each drum is measured against its own average.'] : []),
    ...(analyses.snare?.accents && analyses.snare.others ? ['Accents and other notes are each measured against their own average.'] : []),
  ];
  return [
    el('h4', { class: 'intensity-heading' }, 'Hit intensity'),
    ...perDrum,
    ...(notes.length ? [el('p', { class: 'drift-details' }, notes.join(' '))] : []),
    intensityChart(trace, analyses, dropout),
  ];
}

/** "Kick: 18 ms later than your hands" or "Kick: together with your hands". */
export function kickVerdict(c: KickComparison): string {
  const gap = Math.round(Math.abs(c.differenceMs));
  return gap < c.thresholdMs
    ? 'Kick: together with your hands'
    : `Kick: ${gap} ms ${c.differenceMs > 0 ? 'later' : 'earlier'} than your hands`;
}

/** One line on how the kick sits against the hands; nothing without enough hits on both lines. */
function kickLine(trace: SessionTrace): HTMLElement[] {
  const c = compareKick(trace);
  if (!c) return [];
  const together = Math.round(Math.abs(c.differenceMs)) < c.thresholdMs;
  return [
    el('h4', { class: 'kick-heading' }, 'Kick vs hands'),
    el('p', { class: `kick-verdict ${together ? 'together' : 'apart'}` }, el('strong', {}, kickVerdict(c))),
    el(
      'p',
      { class: 'drift-details' },
      `Average: kick ${formatSignedMs(c.kickMeanMs)} (${c.kickHits} hits) · hands ${formatSignedMs(c.handsMeanMs)} ` +
        `(${c.handsHits} hits${
          c.snareMeanMs === null || c.hihatMeanMs === null
            ? ''
            : `: snare ${formatSignedMs(c.snareMeanMs)}, hi-hat ${formatSignedMs(c.hihatMeanMs)}`
        }) · together within ±${c.thresholdMs} ms`,
    ),
  ];
}

function timingAnalysis(trace: SessionTrace, dropout: Dropout | null): HTMLElement {
  const drift = analyzeDrift(trace);
  const intensity = analyzeKitIntensity(trace);
  // The legend hides chart series by toggling classes on this container.
  const container = el('div', { class: 'timing-analysis' });
  container.append(
    ...(dropout === null ? [] : [dropoutSplit(trace, dropout)]),
    el('h4', {}, 'Timing over the session'),
    el(
      'p',
      { class: `drift-verdict ${drift.verdict}` },
      el('strong', {}, VERDICT_LABEL[drift.verdict]),
    ),
    el('p', { class: 'drift-details' }, driftDetails(drift)),
    deviationChart(trace, dropout),
    measureStrip(trace, drift.perMeasure),
    chartLegend(
      container,
      (['hihat', 'snare', 'kick'] as const).filter((d) =>
        [...trace.hits, ...trace.missed].some((p) => (p.voice ?? 'snare') === d),
      ),
    ),
    ...kickLine(trace),
    ...(Object.keys(intensity).length === 0 ? [] : intensitySection(trace, intensity, dropout)),
  );
  return container;
}
