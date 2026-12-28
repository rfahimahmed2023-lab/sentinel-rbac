/**
 * Four short cues, made from oscillators while they play, so there is no sound file to load. They stay silent until the person
 * has touched the page, when the system asks for less motion, and when they are muted.
 */
import { useSyncExternalStore } from "react";

const KEY = "heimdall.sound"; // A display preference, like the theme.
export type Cue = "lock" | "deny" | "verify" | "tick";

let context: AudioContext | null = null;
const last = new Map<Cue, number>();
const listeners = new Set<() => void>();
const isOn = () => localStorage.getItem(KEY) !== "off";

/** One partial: a pitch that may glide, a quick rise and an exponential fall. Times in seconds. */
interface Partial { type: OscillatorType; from: number; to?: number; at?: number; for: number; loud: number }
/** None is longer than 120 ms. */
export const CUES: Record<Cue, Partial[]> = {
  // Two pins of a vault falling into place over a small weight.
  lock: [
    { type: "triangle", from: 2430, for: 0.028, loud: 0.1 }, { type: "sine", from: 3710, for: 0.02, loud: 0.05 }, { type: "sine", from: 190, to: 120, for: 0.05, loud: 0.16 },
    { type: "triangle", from: 1980, at: 0.052, for: 0.045, loud: 0.12 }, { type: "sine", from: 3180, at: 0.052, for: 0.03, loud: 0.05 }, { type: "sine", from: 150, to: 92, at: 0.052, for: 0.062, loud: 0.2 },
  ],
  deny: [{ type: "sine", from: 148, to: 74, for: 0.115, loud: 0.3 }, { type: "triangle", from: 222, to: 111, for: 0.08, loud: 0.07 }],
  // A fifth and an octave, as from a thin glass.
  verify: [{ type: "sine", from: 1318.5, for: 0.115, loud: 0.085 }, { type: "sine", from: 1975.5, at: 0.012, for: 0.1, loud: 0.05 }, { type: "sine", from: 2637, at: 0.02, for: 0.085, loud: 0.025 }],
  tick: [{ type: "sine", from: 2100, to: 1650, for: 0.016, loud: 0.035 }],
};
/** The same cue twice in a row is one event with two causes. */
const APART_MS = 90;

export function cue(name: Cue): void {
  if (typeof AudioContext === "undefined" || !navigator.userActivation?.hasBeenActive || !isOn()) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const now = performance.now();
  if (now - (last.get(name) ?? -Infinity) < APART_MS) return;
  last.set(name, now);
  context ??= new AudioContext({ latencyHint: "interactive" });
  if (context.state === "suspended") void context.resume();
  for (const { type, from, to = from, at = 0, for: length, loud } of CUES[name]) {
    const start = context.currentTime + 0.004 + at;
    const oscillator = new OscillatorNode(context, { type, frequency: from });
    const gain = new GainNode(context, { gain: 0 });
    oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(loud, start + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + length);
  }
}

export function useSound() {
  const on = useSyncExternalStore((notify) => { listeners.add(notify); return () => void listeners.delete(notify); }, isOn);
  return {
    on,
    toggle() {
      localStorage.setItem(KEY, on ? "off" : "on");
      for (const notify of listeners) notify();
      cue("tick"); // Answers only when it has just been switched on.
    },
  };
}
