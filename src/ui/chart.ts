import {
  DRUM_NAME,
  DRUMS,
  MAX_VELOCITY,
  ROLLING_WINDOW,
  drumOf,
  intensityPoints,
  position,
  rollingAverage,
  scoredHits,
  type Drum,
  type Dropout,
  type IntensityAnalysis,
  type MeasureMean,
  type SessionTrace,
  type TraceHit,
} from '../analysis';
import type { HistoryEntry } from '../history';
import { RESULT_LABEL, formatSignedMs } from '../format';
import { el } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: Array<Node | string>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  node.append(...children);
  return node;
}

const title = (text: string): SVGTitleElement => svg('title', {}, text);

/** Round number of measures/sessions between labels so at most ~`maxLabels` fit. */
function labelEvery(count: number, maxLabels: number): number {
  const raw = Math.max(1, Math.ceil(count / maxLabels));
  return [1, 2, 4, 5, 10, 20, 25, 50, 100].find((s) => s >= raw) ?? raw;
}

/** Tick spacing giving at most `maxTicks` ticks across `range`. */
function tickStep(range: number, maxTicks: number): number {
  return [5, 10, 20, 25, 50, 100, 200, 250, 500].find((s) => range / s <= maxTicks) ?? 1000;
}

// Deviation chart and measure strip share the horizontal layout so bars sit under their measure.
const W = 800;
const LEFT = 64;
const RIGHT = 12;

interface XScale {
  x: (pos: number) => number;
  first: number;
  last: number;
}

function xScale(trace: SessionTrace): XScale {
  const measures = [...trace.hits, ...trace.missed].map((p) => p.measure);
  const first = measures.length ? Math.min(...measures) : 0;
  const last = measures.length ? Math.max(...measures) + 1 : 1;
  const span = last - first;
  return { x: (pos) => LEFT + ((pos - first) / span) * (W - LEFT - RIGHT), first, last };
}

const voiceNote = (p: { voice?: string }): string => (p.voice === 'kick' ? ' (kick)' : p.voice === 'hihat' ? ' (hi-hat)' : '');

/** Marker of a hit at (cx, cy) in its drum's shape: hi-hat diamond, snare circle, kick square. */
function drumMark(drum: Drum, cx: number, cy: number, attrs: Record<string, string | number>, tip: SVGTitleElement): SVGElement {
  if (drum === 'kick') return svg('rect', { ...attrs, x: cx - 4, y: cy - 4, width: 8, height: 8 }, tip);
  if (drum === 'hihat') return svg('path', { ...attrs, d: `M${cx} ${cy - 5}L${cx + 5} ${cy}L${cx} ${cy + 5}L${cx - 5} ${cy}Z` }, tip);
  return svg('circle', { ...attrs, cx, cy, r: 4 }, tip);
}

/** Legend swatch class of each drum's marker shape. */
const DRUM_SHAPE: Record<Drum, string> = { hihat: 'hihat-diamond', snare: 'snare-circle', kick: 'kick-square' };

function hitLabel(h: TraceHit): string {
  const where = `Measure ${h.measure + 1}, step ${h.step + 1}${voiceNote(h)}`;
  if (h.result === 'anchor') return `${where}: first hit (sets the grid)`;
  return `${where}: ${formatSignedMs(h.deviationMs)} (${RESULT_LABEL[h.result]})`;
}

/**
 * Scatter of deviation (late up) against musical position, with tolerance band and rolling mean.
 * `dropout`: where the metronome dropped out and came back, each marked with a vertical line; null = no drop-out.
 */
export function deviationChart(trace: SessionTrace, dropout: Dropout | null): HTMLElement {
  const H = 280;
  const TOP = 16;
  const BOTTOM = 30;
  const { x, first, last } = xScale(trace);
  const steps = trace.stepsPerMeasure;
  const scored = scoredHits(trace);
  const maxAbs = Math.max(0, ...trace.hits.filter((h) => h.result !== 'anchor').map((h) => Math.abs(h.deviationMs)));
  const range = Math.min(250, Math.max(100, 1.2 * maxAbs));
  const y = (ms: number): number => TOP + ((range - ms) / (2 * range)) * (H - TOP - BOTTOM);
  const clampMs = (ms: number): number => Math.max(-range, Math.min(range, ms));
  const plotRight = W - RIGHT;

  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'chart dev-chart',
    role: 'img',
    'aria-label': 'Timing deviation per hit across the session',
  });

  // Tolerance band.
  const tol = Math.min(trace.toleranceMs, range);
  root.append(
    svg('rect', { class: 'tol-band', x: LEFT, y: y(tol), width: plotRight - LEFT, height: y(-tol) - y(tol) },
      title(`Perfect zone ±${trace.toleranceMs} ms`)),
  );

  // Horizontal ticks.
  const step = tickStep(range, 3);
  for (let v = -Math.floor(range / step) * step; v <= range; v += step) {
    root.append(
      svg('line', { class: v === 0 ? 'zero' : 'grid', x1: LEFT, x2: plotRight, y1: y(v), y2: y(v) }),
      svg('text', { class: 'tick', x: LEFT - 6, y: y(v) + 4, 'text-anchor': 'end' }, v === 0 ? '0' : formatSignedMs(v)),
    );
  }
  root.append(
    svg('text', { class: 'axis-label late', x: LEFT + 6, y: TOP + 12 }, 'Too slow ↑'),
    svg('text', { class: 'axis-label early', x: LEFT + 6, y: H - BOTTOM - 6 }, 'Too fast ↓'),
  );

  // Measure gridlines and numbers.
  const every = labelEvery(last - first, 16);
  for (let m = first; m <= last; m++) {
    root.append(svg('line', { class: 'grid measure', x1: x(m), x2: x(m), y1: TOP, y2: H - BOTTOM }));
    if (m < last && (m - first) % every === 0) {
      root.append(
        svg('text', { class: 'tick', x: (x(m) + x(m + 1)) / 2, y: H - BOTTOM + 18, 'text-anchor': 'middle' }, String(m + 1)),
      );
    }
  }

  const marks: Array<[number | null, string, string]> = dropout
    ? [
        [dropout.dropMeasure, `Metronome off from measure ${dropout.dropMeasure + 1}`, 'Metronome off →'],
        [dropout.returnMeasure, `Click back from measure ${(dropout.returnMeasure ?? 0) + 1}`, 'Click back →'],
      ]
    : [];
  for (const [measure, tip, label] of marks) {
    if (measure === null || measure < first || measure > last) continue;
    const dx = x(measure);
    // Near the right edge the label goes left of its line, pointing at it, so it isn't clipped.
    const fitsRight = plotRight - dx >= 110;
    root.append(
      svg('line', { class: 'drop-line', x1: dx, x2: dx, y1: TOP, y2: H - BOTTOM }, title(tip)),
      svg(
        'text',
        { class: 'axis-label drop', x: fitsRight ? dx + 4 : dx - 4, y: H - BOTTOM - 6, 'text-anchor': fitsRight ? 'start' : 'end' },
        label,
      ),
    );
  }

  // Missed notes on the zero line.
  for (const miss of trace.missed) {
    const cx = x(position(miss, steps));
    const cy = y(0);
    root.append(
      svg('path', { class: `miss ${drumOf(miss)}`, d: `M${cx - 4} ${cy - 4}L${cx + 4} ${cy + 4}M${cx - 4} ${cy + 4}L${cx + 4} ${cy - 4}` },
        title(`Measure ${miss.measure + 1}, step ${miss.step + 1}${voiceNote(miss)}: missed`)),
    );
  }

  // Rolling average of scored hits, one line per drum (one drum's offset would otherwise saw-tooth another's).
  const drums = (['hihat', 'snare', 'kick'] as const).filter((d) => scored.some((h) => drumOf(h) === d));
  for (const drum of drums) {
    const line = scored.filter((h) => drumOf(h) === drum);
    if (line.length < 2) continue;
    const avg = rollingAverage(line.map((h) => h.deviationMs));
    const points = line.map((h, i) => `${x(position(h, steps)).toFixed(1)},${y(clampMs(avg[i])).toFixed(1)}`);
    const name = drums.length > 1 ? `${DRUM_NAME[drum]} rolling average` : 'Rolling average';
    root.append(
      svg('polyline', { class: `rolling ${drum}`, points: points.join(' ') }, title(`${name} (${ROLLING_WINDOW} hits)`)),
    );
  }

  // Hits; extras last so their hollow rings stay visible.
  const ordered = [...trace.hits].sort((a, b) => Number(a.result === 'extra') - Number(b.result === 'extra'));
  for (const h of ordered) {
    const cx = x(position(h, steps));
    const cls = h.result === 'anchor' ? 'perfect anchor' : h.result;
    const clamped = Math.abs(h.deviationMs) > range;
    if (clamped) {
      // Triangle pinned to the edge, pointing off-chart.
      const edge = y(clampMs(h.deviationMs));
      const dir = h.deviationMs > 0 ? -1 : 1;
      root.append(
        svg('path', { class: `dot clamped ${cls} ${drumOf(h)}`, d: `M${cx} ${edge}L${cx - 5} ${edge - dir * 8}L${cx + 5} ${edge - dir * 8}Z` },
          title(`${hitLabel(h)} — off the chart`)),
      );
    } else {
      root.append(drumMark(drumOf(h), cx, y(h.deviationMs), { class: `dot ${drumOf(h)} ${cls}` }, title(hitLabel(h))));
    }
  }
  return el('div', { class: 'chart-wrap' }, root);
}

/** Hits within this % of the session average are shaded as even on the intensity chart. */
const EVEN_BAND_PCT = 10;

/**
 * Intensity of each hit as % above/below its own drum's average (the middle line; snare
 * accents and other notes each have their own), with a rolling average per drum and an
 * "even" band; aligned with the deviation chart. Marks have their drum's shape; accented snare
 * hits are triangles. Drop-out points are marked like there. Has its own clickable legend.
 */
export function intensityChart(
  trace: SessionTrace,
  analyses: Partial<Record<Drum, IntensityAnalysis>>,
  dropout: Dropout | null,
): HTMLElement {
  const H = 200;
  const TOP = 16;
  const BOTTOM = 26;
  const { x, first, last } = xScale(trace);
  const steps = trace.stepsPerMeasure;
  const drums = DRUMS.filter((d) => analyses[d]);
  const byDrum = drums.map((drum) => ({ drum, points: intensityPoints(trace, drum) }));
  const points = byDrum.flatMap((d) => d.points);
  const maxAbs = Math.max(0, ...points.map((p) => Math.abs(p.levelPct)));
  const range = Math.min(100, Math.max(25, 1.2 * maxAbs));
  const y = (p: number): number => TOP + ((range - Math.max(-range, Math.min(range, p))) / (2 * range)) * (H - TOP - BOTTOM);
  const plotRight = W - RIGHT;
  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'chart intensity-chart',
    role: 'img',
    'aria-label': 'Hit intensity per hit across the session',
  });

  const band = Math.min(EVEN_BAND_PCT, range);
  root.append(
    svg('rect', { class: 'tol-band', x: LEFT, y: y(band), width: plotRight - LEFT, height: y(-band) - y(band) },
      title(`Even zone: within ±${EVEN_BAND_PCT}% of your average`)),
  );
  const averages = drums
    .map((drum) => {
      const { accents, others } = analyses[drum] as IntensityAnalysis;
      const parts = [accents && `accents ${Math.round(accents.mean)}`, others && `${accents ? 'other notes ' : ''}${Math.round(others.mean)}`];
      return `${drums.length > 1 ? `${DRUM_NAME[drum].toLowerCase()} ` : ''}${parts.filter(Boolean).join(', ')}`;
    })
    .join('; ');
  const step = tickStep(range, 2);
  for (let p = -Math.floor(range / step) * step; p <= range; p += step) {
    root.append(
      svg('line', { class: p === 0 ? 'zero' : 'grid', x1: LEFT, x2: plotRight, y1: y(p), y2: y(p) },
        ...(p === 0 ? [title(`Your average: ${averages} (of ${MAX_VELOCITY})`)] : [])),
      svg('text', { class: 'tick', x: LEFT - 6, y: y(p) + 4, 'text-anchor': 'end' },
        p === 0 ? 'avg' : `${p > 0 ? '+' : '−'}${Math.abs(p)}%`),
    );
  }
  root.append(
    svg('text', { class: 'axis-label harder', x: LEFT + 6, y: TOP + 12 }, 'Harder ↑'),
    svg('text', { class: 'axis-label softer', x: LEFT + 6, y: H - BOTTOM - 6 }, 'Softer ↓'),
  );

  const every = labelEvery(last - first, 16);
  for (let m = first; m <= last; m++) {
    root.append(svg('line', { class: 'grid measure', x1: x(m), x2: x(m), y1: TOP, y2: H - BOTTOM }));
    if (m < last && (m - first) % every === 0) {
      root.append(
        svg('text', { class: 'tick', x: (x(m) + x(m + 1)) / 2, y: H - BOTTOM + 18, 'text-anchor': 'middle' }, String(m + 1)),
      );
    }
  }
  for (const m of dropout ? [dropout.dropMeasure, dropout.returnMeasure] : []) {
    if (m !== null && m >= first && m <= last) {
      root.append(svg('line', { class: 'drop-line', x1: x(m), x2: x(m), y1: TOP, y2: H - BOTTOM }));
    }
  }

  const kit = drums.length > 1;
  for (const { drum, points: line } of byDrum) {
    if (line.length < 2) continue;
    const avg = rollingAverage(line.map((p) => p.levelPct));
    const coords = line.map((p, i) => `${x(position(p.hit, steps)).toFixed(1)},${y(avg[i]).toFixed(1)}`);
    const name = kit ? `${DRUM_NAME[drum]} rolling average` : 'Rolling average';
    root.append(svg('polyline', { class: `rolling ${drum}`, points: coords.join(' ') }, title(`${name} (${ROLLING_WINDOW} hits)`)));
  }
  for (const { drum, points: line } of byDrum) {
    for (const { hit: h, accent, levelPct: p } of line) {
      const cx = x(position(h, steps));
      const cy = y(p);
      const cls = `dot ${drum} ${h.result === 'anchor' ? 'perfect anchor' : h.result}`;
      const rounded = Math.round(p);
      const tip = title(
        `Measure ${h.measure + 1}, step ${h.step + 1}${voiceNote(h)}${accent ? ' (accent)' : ''}: intensity ${h.velocity} ` +
          `(${rounded >= 0 ? '+' : '−'}${Math.abs(rounded)}% vs ${accent ? 'accent ' : kit ? `${DRUM_NAME[drum].toLowerCase()} ` : ''}average)`,
      );
      root.append(
        accent
          ? svg('path', { class: `${cls} accent`, d: `M${cx} ${cy - 5}L${cx + 5} ${cy + 4}L${cx - 5} ${cy + 4}Z` }, tip)
          : drumMark(drum, cx, cy, { class: cls }, tip),
      );
    }
  }
  // The legend toggles `hide-i-…` classes on this wrapper (the timing chart's legend uses its own keys).
  const wrap = el('div', { class: 'chart-wrap intensity' }, root);
  const accents = analyses.snare?.accents && analyses.snare.others;
  wrap.append(
    toggleLegend(wrap, [
      ...(kit || accents
        ? [
            {
              label: 'Drums',
              series: [
                ...(kit ? drums.map((d) => ({ key: `i-${d}`, swatch: DRUM_SHAPE[d], label: DRUM_NAME[d] })) : []),
                ...(accents ? [{ key: 'i-accent', swatch: 'accent-tri', label: 'Snare accent' }] : []),
              ],
            },
          ]
        : []),
      {
        label: 'Lines',
        series: [
          ...(kit
            ? drums.map((d) => ({ key: `i-${d}-avg`, swatch: `rolling ${d}`, label: `${DRUM_NAME[d]} avg` }))
            : [{ key: 'i-avg', swatch: 'rolling', label: `Rolling avg (${ROLLING_WINDOW} hits)` }]),
          { key: 'i-band', swatch: 'band', label: `Within ±${EVEN_BAND_PCT}% of the average` },
        ],
      },
    ]),
  );
  return wrap;
}

/** Bars of mean deviation per measure, aligned under the deviation chart. */
export function measureStrip(trace: SessionTrace, perMeasure: readonly MeasureMean[]): HTMLElement {
  const H = 72;
  const mid = H / 2;
  const half = mid - 6;
  const { x } = xScale(trace);
  // Scale at least to the tolerance so small in-tolerance offsets stay visually small.
  const maxMean = Math.max(10, trace.toleranceMs, ...perMeasure.map((m) => Math.abs(m.meanMs)));
  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'chart measure-strip',
    role: 'img',
    'aria-label': 'Mean deviation per measure',
  });
  root.append(
    svg('text', { class: 'tick', x: LEFT - 6, y: mid - 3, 'text-anchor': 'end' }, 'avg per'),
    svg('text', { class: 'tick', x: LEFT - 6, y: mid + 12, 'text-anchor': 'end' }, 'measure'),
    svg('line', { class: 'zero', x1: LEFT, x2: W - RIGHT, y1: mid, y2: mid }),
  );
  for (const m of perMeasure) {
    const x0 = x(m.measure);
    const width = Math.max(1, x(m.measure + 1) - x0 - 2);
    const h = (Math.abs(m.meanMs) / maxMean) * half;
    const cls = Math.round(m.meanMs) === 0 ? 'perfect' : m.meanMs > 0 ? 'late' : 'early';
    root.append(
      svg('rect', { class: `mbar ${cls}`, x: x0 + 1, y: m.meanMs > 0 ? mid - h : mid, width, height: Math.max(1, h) },
        title(`Measure ${m.measure + 1}: mean ${formatSignedMs(m.meanMs)} over ${m.count} hit${m.count === 1 ? '' : 's'}`)),
    );
  }
  return el('div', { class: 'chart-wrap' }, root);
}

/** One legend entry: `key` names the `hide-<key>` class it toggles on the legend's scope (see style.css). */
interface Series {
  key: string;
  swatch: string;
  label: string;
}

/** A labelled row of legend entries (the label is left out for a single unlabelled group). */
interface SeriesGroup {
  label?: string;
  series: readonly Series[];
}

/**
 * A legend whose entries are buttons: clicking one shows or hides that series by toggling
 * `hide-<key>` on `scope` (the element holding the chart). Keys in `hidden` start hidden.
 */
function toggleLegend(scope: HTMLElement, groups: readonly SeriesGroup[], hidden: readonly string[] = []): HTMLElement {
  const legend = el('div', { class: 'chart-legend grouped', role: 'group', 'aria-label': 'Show or hide on the chart' });
  for (const group of groups) {
    const row = el('div', { class: 'legend-group' }, ...(group.label ? [el('span', { class: 'legend-label' }, group.label)] : []));
    legend.append(row);
    for (const s of group.series) legendButton(scope, row, s, hidden);
  }
  return legend;
}

/** Appends the toggle button for `s` to `row`, applying its starting state to `scope`. */
function legendButton(scope: HTMLElement, row: HTMLElement, s: Series, hidden: readonly string[]): void {
  const shown = !hidden.includes(s.key);
  const button = el(
    'button',
    { type: 'button', class: 'legend-item', 'aria-pressed': String(shown), title: 'Show or hide' },
    el('span', { class: `swatch ${s.swatch}` }),
    s.label,
  );
  scope.classList.toggle(`hide-${s.key}`, !shown);
  button.addEventListener('click', () => {
    const show = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(show));
    scope.classList.toggle(`hide-${s.key}`, !show);
  });
  row.append(button);
}

/** Series hidden until clicked, so the chart starts simple. */
const HIDDEN_BY_DEFAULT: readonly string[] = ['extra'];

/**
 * Clickable legend for the deviation chart inside `scope`, in three rows: timing (the colour
 * of every mark, whatever the drum), drums (the shape of each drum's marks) and lines (one
 * rolling average per drum, the perfect zone). `drums`: the drums the session had, in kit
 * order; with a single drum the Drums row is left out. Extra hits start hidden.
 */
export function chartLegend(scope: HTMLElement, drums: readonly Drum[]): HTMLElement {
  const kit = drums.length > 1;
  const groups: SeriesGroup[] = [
    {
      label: 'Timing',
      series: [
        { key: 'perfect', swatch: 'chip perfect', label: 'Perfect' },
        { key: 'early', swatch: 'chip early', label: 'Too fast' },
        { key: 'late', swatch: 'chip late', label: 'Too slow' },
        { key: 'extra', swatch: 'extra', label: 'Extra' },
        { key: 'miss', swatch: 'miss', label: 'Missed' },
      ],
    },
    ...(kit ? [{ label: 'Drums', series: drums.map((d) => ({ key: d, swatch: DRUM_SHAPE[d], label: DRUM_NAME[d] })) }] : []),
    {
      label: 'Lines',
      series: [
        ...(kit
          ? drums.map((d) => ({ key: `${d}-avg`, swatch: `rolling ${d}`, label: `${DRUM_NAME[d]} avg` }))
          : [{ key: 'avg', swatch: 'rolling', label: `Rolling avg (${ROLLING_WINDOW} hits)` }]),
        { key: 'band', swatch: 'band', label: 'Perfect zone' },
      ],
    },
  ];
  return toggleLegend(scope, groups, HIDDEN_BY_DEFAULT);
}

/** Perfect % (left axis) and mean |deviation| (right axis) per session, oldest → newest. */
export function progressChart(newestFirst: readonly HistoryEntry[]): HTMLElement {
  const entries = [...newestFirst].reverse();
  const H = 180;
  const L = 44;
  const R = 52;
  const TOP = 14;
  const BOTTOM = 24;
  const n = entries.length;
  const x = (i: number): number => (n === 1 ? (L + W - R) / 2 : L + (i / (n - 1)) * (W - L - R));
  const yPct = (p: number): number => TOP + ((100 - p) / 100) * (H - TOP - BOTTOM);
  const devStep = tickStep(Math.max(10, ...entries.map((e) => e.meanAbsDeviationMs)), 4);
  const devMax = Math.ceil(Math.max(10, ...entries.map((e) => e.meanAbsDeviationMs)) / devStep) * devStep;
  const yDev = (ms: number): number => TOP + ((devMax - ms) / devMax) * (H - TOP - BOTTOM);

  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'chart progress-chart',
    role: 'img',
    'aria-label': 'Perfect percentage and mean deviation per session over time',
  });
  for (let p = 0; p <= 100; p += 25) {
    root.append(
      svg('line', { class: p === 0 ? 'zero' : 'grid', x1: L, x2: W - R, y1: yPct(p), y2: yPct(p) }),
      svg('text', { class: 'tick perfect', x: L - 6, y: yPct(p) + 4, 'text-anchor': 'end' }, `${p}%`),
    );
  }
  for (let ms = 0; ms <= devMax; ms += devStep) {
    root.append(svg('text', { class: 'tick dev', x: W - R + 6, y: yDev(ms) + 4 }, `${ms} ms`));
  }
  const every = labelEvery(n, 12);
  entries.forEach((_, i) => {
    if ((n - 1 - i) % every === 0) {
      root.append(svg('text', { class: 'tick', x: x(i), y: H - BOTTOM + 16, 'text-anchor': 'middle' }, `#${i + 1}`));
    }
  });

  const line = (cls: string, y: (e: HistoryEntry) => number, label: (e: HistoryEntry) => string): void => {
    if (n > 1) root.append(svg('polyline', { class: `line ${cls}`, points: entries.map((e, i) => `${x(i)},${y(e)}`).join(' ') }));
    entries.forEach((e, i) => {
      root.append(svg('circle', { class: `point ${cls}`, cx: x(i), cy: y(e), r: n > 60 ? 2 : 3.5 },
        title(`${new Date(e.date).toLocaleString()} — ${label(e)}`)));
    });
  };
  line('dev', (e) => yDev(e.meanAbsDeviationMs), (e) => `mean |dev| ${e.meanAbsDeviationMs.toFixed(1)} ms`);
  line('perfect', (e) => yPct(e.percent.perfect), (e) => `${e.percent.perfect.toFixed(1)}% perfect`);

  const wrap = el('div', { class: 'progress' });
  wrap.append(
    toggleLegend(wrap, [
      {
        series: [
          { key: 'pct', swatch: 'line-perfect', label: 'Perfect % (left)' },
          { key: 'dev', swatch: 'line-dev', label: 'Mean |deviation| (right)' },
        ],
      },
    ]),
    el('div', { class: 'chart-wrap' }, root),
  );
  return wrap;
}
