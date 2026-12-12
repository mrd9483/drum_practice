/** Simple WebAudio-synthesized metronome voices, each with a distinct downbeat accent. */

export const VOICES = [
  { id: 'click', label: 'Click' },
  { id: 'woodblock', label: 'Woodblock' },
  { id: 'cowbell', label: 'Cowbell' },
  { id: 'hihat', label: 'Hi-hat' },
  { id: 'beep', label: 'Beep' },
  { id: 'clave', label: 'Clave / rim' },
] as const;

export type VoiceId = (typeof VOICES)[number]['id'];

export const DEFAULT_VOICE: VoiceId = 'click';

export function isVoiceId(value: unknown): value is VoiceId {
  return VOICES.some((v) => v.id === value);
}

/** Percussive envelope: instant attack to `peak`, exponential decay over `decaySec`. */
function envelope(ctx: AudioContext, when: number, peak: number, decaySec: number): GainNode {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(peak, when + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + decaySec);
  gain.connect(ctx.destination);
  return gain;
}

function tone(
  ctx: AudioContext,
  out: AudioNode,
  when: number,
  type: OscillatorType,
  freq: number,
  durSec: number,
): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  osc.connect(out);
  osc.start(when);
  osc.stop(when + durSec);
  return osc;
}

let noiseBuffer: AudioBuffer | null = null;

function noise(ctx: AudioContext, out: AudioNode, when: number, durSec: number): AudioBufferSourceNode {
  if (!noiseBuffer || noiseBuffer.sampleRate !== ctx.sampleRate) {
    noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.2), ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  src.connect(out);
  src.start(when);
  src.stop(when + durSec);
  return src;
}

/**
 * Schedules one metronome sound at AudioContext time `when`.
 * Returns the scheduled source nodes so the caller can cancel them.
 */
export function playVoice(
  ctx: AudioContext,
  voice: VoiceId,
  when: number,
  accent: boolean,
): AudioScheduledSourceNode[] {
  switch (voice) {
    case 'click': {
      const out = envelope(ctx, when, accent ? 0.9 : 0.5, 0.04);
      return [tone(ctx, out, when, 'sine', accent ? 1600 : 1000, 0.05)];
    }
    case 'woodblock': {
      const out = envelope(ctx, when, accent ? 0.8 : 0.5, 0.08);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = accent ? 1250 : 900;
      bp.Q.value = 8;
      bp.connect(out);
      return [tone(ctx, bp, when, 'triangle', accent ? 1250 : 900, 0.1)];
    }
    case 'cowbell': {
      const out = envelope(ctx, when, accent ? 0.45 : 0.25, accent ? 0.35 : 0.2);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = accent ? 1000 : 800;
      bp.Q.value = 3;
      bp.connect(out);
      const base = accent ? 1.25 : 1;
      return [
        tone(ctx, bp, when, 'square', 540 * base, 0.4),
        tone(ctx, bp, when, 'square', 800 * base, 0.4),
      ];
    }
    case 'hihat': {
      const out = envelope(ctx, when, accent ? 0.7 : 0.35, accent ? 0.12 : 0.05);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = accent ? 6000 : 8000;
      hp.connect(out);
      return [noise(ctx, hp, when, 0.15)];
    }
    case 'beep': {
      const out = envelope(ctx, when, accent ? 0.5 : 0.3, 0.09);
      return [tone(ctx, out, when, 'sine', accent ? 880 : 660, 0.1)];
    }
    case 'clave': {
      const out = envelope(ctx, when, accent ? 0.8 : 0.5, 0.03);
      const parts: AudioScheduledSourceNode[] = [tone(ctx, out, when, 'sine', accent ? 2500 : 2000, 0.05)];
      if (accent) {
        // Rim-shot crack on the downbeat.
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 3000;
        hp.connect(out);
        parts.push(noise(ctx, hp, when, 0.03));
      }
      return parts;
    }
  }
}
