import { useLayoutEffect, useRef, useState } from "react";

/**
 * The gate never opens in silence. First the core ignites behind shut blades, then the beam fires through the
 * middle, and only that force throws the blades open.
 */
export type Stage = "ignition" | "beam" | "open";
export const BEAM_AT = 350;
export const OPEN_AT = 850;
/** The whole sequence. Signing in waits this long before the dashboard appears. */
export const GATE_MS = 1350;
/** A pulse fired for fun holds the gate open for a moment, and then lets it close. */
const PULSE_MS = GATE_MS + 550;

export const stageAt = (ms: number): Stage => (ms < BEAM_AT ? "ignition" : ms < OPEN_AT ? "beam" : "open");

export interface Shot { stage: Stage; at: number }

/** Plays the sequence when the gate is told to open, and once for each new pulse. Null means nothing is firing. */
export function useFire(opening: boolean, pulse: number, still: boolean): Shot | null {
  const [shot, setShot] = useState<Shot | null>(null);
  const seen = useRef(pulse);
  useLayoutEffect(() => {
    const pulsed = pulse !== seen.current;
    seen.current = pulse;
    if (still || !(opening || pulsed)) { setShot(null); return; }
    const at = performance.now();
    setShot({ stage: "ignition", at });
    const timers = [
      setTimeout(() => setShot({ stage: "beam", at }), BEAM_AT),
      setTimeout(() => setShot({ stage: "open", at }), OPEN_AT),
      ...(opening ? [] : [setTimeout(() => setShot(null), PULSE_MS)]),
    ];
    return () => timers.forEach(clearTimeout);
  }, [opening, pulse, still]);
  return shot;
}
