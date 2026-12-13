export interface SessionConfig {
  /** Quarter-note BPM, > 0. */
  bpm: number;
  /** e.g. 4 */
  beatsPerMeasure: number;
  /** Steps per beat: integer 1..12 (4 = 16ths, 12 = mixed triplets/16ths). */
  subdivision: number;
  /** Length beatsPerMeasure * subdivision, at least one true. */
  steps: boolean[];
  /** Accented steps, same length as `steps`; absent when the pattern has no accents. Not used for timing. */
  accents?: boolean[];
  /** Max |deviation| still counted as perfect, e.g. 30. */
  toleranceMs: number;
  /** Measures of silence that end the session, e.g. 8. Unused when lengthMeasures is set. */
  silenceMeasures: number;
  /**
   * Fixed-length mode: the session covers exactly measures [0, lengthMeasures) from the grid
   * origin, ends right after the last note's match window, and counts every note in it.
   */
  lengthMeasures?: number;
}

export type HitResult = 'perfect' | 'early' | 'late' | 'extra';

export interface HitEvent {
  time: number;
  result: HitResult;
  deviationMs: number;
  /** Matched expected note position. */
  measure: number;
  step: number;
  /** Set only on the first hit of a first-hit-anchored session (deviation forced to 0, unscored). */
  anchor?: true;
  /** How hard the hit was (MIDI velocity 1–127); absent for keyboard/TAP hits. */
  velocity?: number;
}

export interface Summary {
  totalExpected: number;
  perfect: number;
  early: number;
  late: number;
  missed: number;
  extra: number;
  percent: { perfect: number; early: number; late: number; missed: number };
  /** Counted measures: through the last played one, or the full length in fixed-length mode. */
  measuresPlayed: number;
  /** Over perfect/early/late hits, excluding the anchor hit (first-hit mode only). */
  meanAbsDeviationMs: number;
  hits: HitEvent[];
  /** Unplayed expected notes within the counted measures, ascending. */
  missedNotes: { measure: number; step: number }[];
}
