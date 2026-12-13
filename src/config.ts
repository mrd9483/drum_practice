import type { SessionConfig } from './engine';
import {
  fitEntries,
  fromSteps,
  isValidEntryList,
  parseEntries,
  STEP_SUBDIVISIONS,
  type NoteEntry,
} from './notation/pattern';

const SUBDIVISION_LABELS: Readonly<Record<number, string>> = {
  1: 'Quarters',
  2: '8ths',
  3: 'Triplets',
  4: '16ths',
  6: '16th triplets',
  12: 'Triplets + 16ths',
};

/** Human name of the step resolution a pattern was played on. */
export function subdivisionLabel(subdivision: number): string {
  return SUBDIVISION_LABELS[subdivision] ?? `÷${subdivision}`;
}

export const MAX_BEATS = 16;

/** Quarter-note pattern: only the first step of each beat is on. */
export function defaultSteps(beatsPerMeasure: number, subdivision: number): boolean[] {
  return Array.from({ length: beatsPerMeasure * subdivision }, (_, i) => i % subdivision === 0);
}

export function defaultConfig(): SessionConfig {
  return {
    bpm: 90,
    beatsPerMeasure: 4,
    subdivision: 1,
    steps: defaultSteps(4, 1),
    toleranceMs: 30,
    silenceMeasures: 8,
  };
}

/** Returns an error message if the grid shape can't be rendered/edited, else null. */
export function gridShapeError(beatsPerMeasure: number, subdivision: number): string | null {
  if (!Number.isInteger(beatsPerMeasure) || beatsPerMeasure < 1 || beatsPerMeasure > MAX_BEATS) {
    return `Beats per measure must be a whole number from 1 to ${MAX_BEATS}.`;
  }
  if (!STEP_SUBDIVISIONS.includes(subdivision)) {
    return `Subdivision must be one of ${STEP_SUBDIVISIONS.join(', ')} steps per beat.`;
  }
  return null;
}

/**
 * The notated pattern for `config`: the stored entry list fitted to its measure, or, when
 * absent or malformed, the config's step grid converted to notation (older versions only
 * stored the grid; a fresh config's grid is four quarter notes).
 */
export function parseStoredPattern(raw: string | null, config: SessionConfig): NoteEntry[] {
  let entries: NoteEntry[] | null = null;
  try {
    if (raw) entries = parseEntries(JSON.parse(raw));
  } catch {
    // Corrupt JSON: fall back to the grid.
  }
  if (entries && isValidEntryList(entries, MAX_BEATS)) {
    return fitEntries(entries, config.beatsPerMeasure);
  }
  return fromSteps(config.steps, config.subdivision);
}

/**
 * A stored optional line (hi-hat, kick) fitted to `beats`; [] when absent or malformed
 * (patterns had only the snare line before).
 */
export function parseStoredLine(raw: string | null, beats: number): NoteEntry[] {
  try {
    const entries = raw ? parseEntries(JSON.parse(raw)) : null;
    return entries && isValidEntryList(entries, MAX_BEATS) ? fitEntries(entries, beats) : [];
  } catch {
    return [];
  }
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Parses a stored config, falling back to defaults for anything missing or malformed. */
export function parseStoredConfig(raw: string | null): SessionConfig {
  const base = defaultConfig();
  if (!raw) return base;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return base;
  }
  if (typeof data !== 'object' || data === null) return base;
  const d = data as Record<string, unknown>;
  const cfg: SessionConfig = {
    bpm: finiteOr(d.bpm, base.bpm),
    beatsPerMeasure: finiteOr(d.beatsPerMeasure, base.beatsPerMeasure),
    subdivision: finiteOr(d.subdivision, base.subdivision),
    steps: base.steps,
    toleranceMs: finiteOr(d.toleranceMs, base.toleranceMs),
    silenceMeasures: finiteOr(d.silenceMeasures, base.silenceMeasures),
  };
  if (gridShapeError(cfg.beatsPerMeasure, cfg.subdivision) !== null) {
    cfg.beatsPerMeasure = base.beatsPerMeasure;
    cfg.subdivision = base.subdivision;
  }
  const len = cfg.beatsPerMeasure * cfg.subdivision;
  const steps = d.steps;
  cfg.steps =
    Array.isArray(steps) && steps.length === len && steps.every((s) => typeof s === 'boolean')
      ? (steps as boolean[])
      : defaultSteps(cfg.beatsPerMeasure, cfg.subdivision);
  return cfg;
}
