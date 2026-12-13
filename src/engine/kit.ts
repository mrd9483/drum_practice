import { TimingSession, validateConfig } from './session';
import type { HitEvent, SessionConfig, Summary, Voice } from './types';

const pct = (count: number, total: number): number => (total === 0 ? 0 : Math.round((count / total) * 1000) / 10);

/**
 * A practice session over the pattern's lines (snare, plus optional hi-hat and kick): one
 * TimingSession per line on a shared grid, so a kick hit is only ever matched to a kick note,
 * a hi-hat hit to a hi-hat note, and so on. A hit for a line the pattern doesn't have counts
 * on the snare line, or on the first line when there is no snare line (with only a snare
 * line, every hit counts on it, as before the other lines existed).
 */
export class KitSession {
  readonly stepMs: number;
  readonly measureMs: number;
  private readonly lines: ReadonlyArray<{ voice: Voice; session: TimingSession }>;

  constructor(config: SessionConfig) {
    const err = validateConfig(config);
    if (err) throw new Error(`Invalid session config: ${err}`);
    const { hihatSteps, kickSteps, accents, ...base } = config;
    const lines: Array<{ voice: Voice; session: TimingSession }> = [];
    const add = (voice: Voice, steps: boolean[] | undefined, lineAccents?: boolean[]): void => {
      if (!steps?.some(Boolean)) return;
      const cfg: SessionConfig = { ...base, steps, ...(lineAccents ? { accents: lineAccents } : {}) };
      lines.push({ voice, session: new TimingSession(cfg) });
    };
    add('snare', base.steps, accents);
    add('hihat', hihatSteps);
    add('kick', kickSteps);
    this.lines = lines;
    this.stepMs = lines[0].session.stepMs;
    this.measureMs = lines[0].session.measureMs;
  }

  get started(): boolean {
    return this.lines[0].session.started;
  }

  get gridOrigin(): number | null {
    return this.lines[0].session.gridOrigin;
  }

  /** Fixed-length mode: when the last line's last match window closes; null otherwise or before the origin. */
  get endTime(): number | null {
    let end: number | null = null;
    for (const { session } of this.lines) {
      const e = session.endTime;
      if (e === null) return null;
      end = end === null ? e : Math.max(end, e);
    }
    return end;
  }

  /** Measure 0 begins at `originMs` on every line. */
  start(originMs: number): void {
    for (const { session } of this.lines) session.start(originMs);
  }

  /**
   * Scores a hit on its line (see the class comment for hits on a missing line). Without an
   * origin, the first hit anchors its line's first note and fixes the grid for every line.
   */
  hit(timeMs: number, voice: Voice, velocity?: number): HitEvent | null {
    const line =
      this.lines.find((l) => l.voice === voice) ?? this.lines.find((l) => l.voice === 'snare') ?? this.lines[0];
    const anchoring = !line.session.started;
    const event = line.session.hit(timeMs, velocity);
    if (anchoring && event) {
      const origin = line.session.gridOrigin as number;
      for (const other of this.lines) if (other !== line) other.session.start(origin);
    }
    return event && line.voice !== 'snare' ? { ...event, voice: line.voice } : event;
  }

  missedSoFar(nowMs: number): number {
    const reached = this.measuresReached();
    return this.lines.reduce((sum, { session }) => sum + session.missedSoFar(nowMs, reached), 0);
  }

  /** Fixed-length: past endTime. Otherwise: silenceMeasures without a hit on any line. */
  isFinished(nowMs: number): boolean {
    const end = this.endTime;
    if (end !== null) return nowMs > end;
    return this.lines.every(({ session }) => session.isFinished(nowMs));
  }

  /** Every line counted over the same measures: as far as play reached on any of them. */
  summary(): Summary {
    const reached = this.measuresReached();
    const parts = this.lines.map(({ voice, session }) => {
      const s = session.summary(reached);
      if (voice === 'snare') return s;
      return {
        ...s,
        hits: s.hits.map((h) => ({ ...h, voice })),
        missedNotes: s.missedNotes.map((m) => ({ ...m, voice })),
      };
    });
    if (parts.length === 1) return parts[0];
    const sum = (key: 'totalExpected' | 'perfect' | 'early' | 'late' | 'missed' | 'extra'): number =>
      parts.reduce((total, p) => total + p[key], 0);
    const totalExpected = sum('totalExpected');
    const [perfect, early, late, missed] = [sum('perfect'), sum('early'), sum('late'), sum('missed')];
    const hits = parts.flatMap((p) => p.hits).sort((a, b) => a.time - b.time);
    const scored = hits.filter((h) => h.result !== 'extra' && !h.anchor);
    const order: Record<string, number> = { hihat: 1, kick: 2 };
    return {
      totalExpected,
      perfect,
      early,
      late,
      missed,
      extra: sum('extra'),
      percent: {
        perfect: pct(perfect, totalExpected),
        early: pct(early, totalExpected),
        late: pct(late, totalExpected),
        missed: pct(missed, totalExpected),
      },
      measuresPlayed: Math.max(...parts.map((p) => p.measuresPlayed)),
      meanAbsDeviationMs: scored.length === 0 ? 0 : scored.reduce((s, h) => s + Math.abs(h.deviationMs), 0) / scored.length,
      hits,
      missedNotes: parts
        .flatMap((p) => p.missedNotes)
        .sort((a, b) => a.measure - b.measure || a.step - b.step || (order[a.voice ?? ''] ?? 0) - (order[b.voice ?? ''] ?? 0)),
    };
  }

  private measuresReached(): number {
    return Math.max(...this.lines.map(({ session }) => session.measuresReached));
  }
}
