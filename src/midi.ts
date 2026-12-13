import type { Voice } from './engine';
import type { HitHandler } from './input';

export interface MidiInputInfo {
  id: string;
  name: string;
}

export type MidiStatus =
  | { kind: 'pending' }
  | { kind: 'unsupported' }
  | { kind: 'denied'; message: string }
  | { kind: 'ready'; inputs: MidiInputInfo[] };

export const ALL_INPUTS = 'all';

/** True for a Note On message (0x9n) with non-zero velocity, any channel/note. */
export function isNoteOn(data: ArrayLike<number> | null): boolean {
  return data !== null && data.length >= 3 && (data[0] & 0xf0) === 0x90 && data[2] > 0;
}

/**
 * Listens to Web MIDI inputs and reports Note On hits with their event timestamps, velocities
 * and voice (`voiceOf` maps the note number, e.g. the learned kick pad).
 */
export class MidiHitSource {
  private access: MIDIAccess | null = null;
  private selected = ALL_INPUTS;
  private learner: ((note: number) => void) | null = null;

  constructor(
    private readonly onHit: HitHandler,
    private readonly onStatus: (status: MidiStatus) => void,
    private readonly voiceOf: (note: number) => Voice,
  ) {}

  /** The next Note On goes to `onNote` instead of being a hit (e.g. "hit your kick pad"); null cancels. */
  learnNext(onNote: ((note: number) => void) | null): void {
    this.learner = onNote;
  }

  async init(): Promise<void> {
    if (typeof navigator.requestMIDIAccess !== 'function') {
      this.onStatus({ kind: 'unsupported' });
      return;
    }
    this.onStatus({ kind: 'pending' });
    try {
      this.access = await navigator.requestMIDIAccess();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.onStatus({ kind: 'denied', message });
      return;
    }
    this.access.onstatechange = () => this.attach();
    this.attach();
  }

  select(id: string): void {
    this.selected = id;
  }

  private attach(): void {
    if (!this.access) return;
    const inputs: MidiInputInfo[] = [];
    for (const input of this.access.inputs.values()) {
      if (input.state !== 'connected') continue;
      // Assigning onmidimessage implicitly opens the port.
      if (input.onmidimessage !== this.handleMessage) input.onmidimessage = this.handleMessage;
      inputs.push({ id: input.id, name: input.name || input.manufacturer || input.id });
    }
    this.onStatus({ kind: 'ready', inputs });
  }

  private readonly handleMessage = (e: MIDIMessageEvent): void => {
    if (this.selected !== ALL_INPUTS && (e.currentTarget as MIDIInput).id !== this.selected) return;
    const data = e.data;
    if (data === null || !isNoteOn(data)) return;
    const learner = this.learner;
    if (learner) {
      this.learner = null;
      learner(data[1]);
      return;
    }
    this.onHit(e.timeStamp, 'midi', this.voiceOf(data[1]), data[2]);
  };
}
