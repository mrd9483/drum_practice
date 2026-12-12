/** Where a hit came from; latency calibration is stored per kind. */
export type InputKind = 'keyboard' | 'midi';

export const INPUT_KINDS: readonly InputKind[] = ['keyboard', 'midi'];

/** `velocity`: how hard the hit was, MIDI 1–127; absent for keyboard/TAP hits, which have no intensity. */
export type HitHandler = (timeMs: number, kind: InputKind, velocity?: number) => void;

const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', 'email', 'url', 'tel', 'password']);

/** True when keystrokes should go to a text-like field instead of being treated as hits. */
export function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target instanceof HTMLElement && target.isContentEditable;
}

/** Spacebar → hit at the key event's timestamp. Returns a detach function. */
export function attachSpacebar(onHit: HitHandler): () => void {
  const isSpace = (e: KeyboardEvent): boolean => e.code === 'Space' || e.key === ' ';
  const down = (e: KeyboardEvent): void => {
    if (!isSpace(e) || isTextEntry(e.target)) return;
    // Stops page scroll and keeps focused buttons from being activated.
    e.preventDefault();
    if (!e.repeat) onHit(e.timeStamp, 'keyboard');
  };
  const up = (e: KeyboardEvent): void => {
    if (isSpace(e) && !isTextEntry(e.target)) e.preventDefault();
  };
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
  };
}

/** Pointer-down on the element → hit. */
export function attachTapButton(button: HTMLElement, onHit: HitHandler): void {
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    onHit(e.timeStamp, 'keyboard');
  });
}
