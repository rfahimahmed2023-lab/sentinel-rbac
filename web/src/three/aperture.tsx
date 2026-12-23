import { type CSSProperties, useId } from "react";
import { useFlat } from "../lib/motion";
import { type Shot, type Stage, useFire } from "./fire";
import { with2dFallback } from "./lazy";
import { RUNES } from "./runes";

/**
 * idle: waiting. checking: the server is working. verified: the chain is intact. open: signed in.
 * armed: a confirmation email is on its way. denied: refused once. locked: locked out, or tampering found.
 */
export type ApertureState = "idle" | "checking" | "verified" | "open" | "armed" | "denied" | "locked";
export type ApertureMode = "hero" | "portal" | "free";
export interface ApertureProps {
  state: ApertureState;
  /** Characters typed into a password field, up to NOTCHES. The ring moves on by one for each. */
  charge?: number;
  /** Turns the energy from cyan and violet to magenta and gold, for creating something new. */
  warm?: boolean;
  /** The sequence that is playing. */
  shot?: Shot | null;
  /** How much of the box the gate leaves free on each side for its light, as a share of its own size. */
  room?: number;
  /** How far the gate is turned to the right, in radians. */
  yaw?: number;
  /**
   * hero: the shutter floats over a round metal plate, as on the start page. portal: the blades are out of the way and dark
   * glass fills the opening, on a titanium pedestal. free: the shutter of the start page without its plate, as on the overview.
   * Without a mode it is the lighter gate beside the sign-in form, with six clamps and no inner teeth.
   */
  mode?: ApertureMode | undefined;
  /** Sends out its beam all the time, and not only when it fires. */
  beam?: boolean;
}

export const NOTCHES = 15;
export const BLADES = 9;

export const APERTURE_COLOR: Record<ApertureState, string> = {
  idle: "#C89B4B", checking: "#E5B45C", verified: "#10B981", open: "#D8BC82", armed: "#C8A96A", denied: "#EF4444", locked: "#EF4444",
};
/** Cyan, electric violet, magenta and molten gold. */
export const PRISM = ["#22D3EE", "#8B5CF6", "#EC4899", "#F59E0B"];
const CLOSED: Record<ApertureState, number> = { idle: 0.3, checking: 0.44, verified: 0.22, open: -1.5, armed: 0.18, denied: 1, locked: 1 };
/** The blades lock tighter while the core ignites and the beam fires, and give way only after that. */
const HELD = 0.66;
/** How far each blade swings in: 1 is shut, 0 is open, and below 0 it leaves the opening completely. */
export const closedness = (state: ApertureState, charge = 0, stage: Stage | null = null, mode?: ApertureMode) =>
  // Nothing stands before the glass of a portal, except when it slams shut.
  mode === "portal" ? (!stage && (state === "denied" || state === "locked") ? 1 : CLOSED.open) : stage ? (stage === "open" ? CLOSED.open : HELD) : CLOSED[state] - (state === "idle" && charge >= NOTCHES ? 0.14 : 0);
/** How far the drawing reaches up and down, with what the gate stands on or over. The gate itself is 2.35 in radius. */
export const REACH: Record<ApertureMode, readonly [top: number, bottom: number]> = { free: [2.35, -2.35], hero: [2.5, -3.5], portal: [2.42, -3.75] };
export const CLAMPS = 8;
/** The gate without a mode. */
export const FEWER_CLAMPS = 6;
/** A blade's turn around its pivot, in radians. */
export const bladeAngle = (closed: number) => 0.02 + closed * 0.58;

/** The blade's outline around its pivot: a crescent that reaches past the middle when shut. */
export const PIVOT = 1.62;
const start = (angle: number) => `${(-PIVOT + (PIVOT + 0.16) * Math.cos(angle)).toFixed(3)} ${((PIVOT + 0.16) * Math.sin(angle)).toFixed(3)}`;
const BLADE = `M0.16 0.1 L${start(0.06)} A${PIVOT + 0.16} ${PIVOT + 0.16} 0 0 1 ${start(1.62)} Q-1.5 1.02 -0.98 0.42 Q-0.55 -0.1 0.16 0.1Z`;
const ring = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * The same gate as the 3D one, with the same blades and states, as an SVG. It shows while 3D loads and
 * in 2D mode. Movement is CSS, on transform and opacity only, and stops with the system's reduced-motion setting.
 */
export function FlatAperture({ state, charge = 0, warm = false, shot = null, room = 0.1, beam = false, mode }: ApertureProps) {
  const id = useId();
  const color = APERTURE_COLOR[state];
  const alarm = state === "denied" || state === "locked";
  const prism = alarm ? ["#F87171", "#EF4444", "#B91C1C", "#7F1D1D"] : PRISM;
  const [top, bottom] = REACH[mode ?? "free"];
  const half = 2.35 * (1 + room);
  const tall = (top - bottom) * (1 + room);
  const portal = mode === "portal";
  const lit = Math.min(charge, NOTCHES);
  const turn = `rotate(${bladeAngle(closedness(state, charge, shot?.stage, mode))}rad)`;
  const blade = (i: number) => (
    <g key={i} transform={`rotate(${(-360 / BLADES) * i}) translate(${PIVOT} 0) scale(1 -1)`}>
      <path className="gate-blade" d={BLADE} fill={`url(#${id}blade)`} stroke="#3A404B" strokeWidth="0.012" style={{ transform: turn }} />
    </g>
  );
  return (
    <svg viewBox={`${-half} ${-(top + bottom) / 2 - tall / 2} ${half * 2} ${tall}`} className="gate absolute inset-0 m-auto size-full overflow-visible" fill="none" aria-hidden data-state={state} data-stage={shot?.stage} data-live>
      <defs>
        <clipPath id={`${id}seam`}><path d="M0 0 L3 0.8 V-6 H1.4Z" /></clipPath>
        <clipPath id={`${id}clip`}><circle r="1.76" /></clipPath>
        <radialGradient id={`${id}core`}>
          <stop offset="0" stopColor="#fff" /><stop offset="0.16" stopColor={alarm ? "#FCA5A5" : "#E8F9FF"} /><stop offset="0.36" stopColor={prism[0]} stopOpacity="0.75" />
          <stop offset="0.62" stopColor={prism[1]} stopOpacity="0.5" /><stop offset="0.85" stopColor={prism[2]} stopOpacity="0.3" /><stop offset="1" stopColor={prism[3]} stopOpacity="0.12" />
        </radialGradient>
        {ring(4).map((i) => <radialGradient key={i} id={`${id}tint${i}`}><stop offset="0" stopColor={prism[i]} stopOpacity="0.95" /><stop offset="1" stopColor={prism[i]} stopOpacity="0" /></radialGradient>)}
        <radialGradient id={`${id}warm`}><stop offset="0" stopColor="#fff" /><stop offset="0.3" stopColor="#F59E0B" stopOpacity="0.85" /><stop offset="0.7" stopColor="#EC4899" stopOpacity="0.55" /><stop offset="1" stopColor="#8B5CF6" stopOpacity="0" /></radialGradient>
        <radialGradient id={`${id}halo`}><stop offset="0.5" stopColor={prism[1]} stopOpacity="0" /><stop offset="0.72" stopColor={prism[1]} stopOpacity="0.32" /><stop offset="1" stopColor={prism[0]} stopOpacity="0" /></radialGradient>
        <radialGradient id={`${id}hot`}><stop offset="0" stopColor="#fff" /><stop offset="0.35" stopColor="#E0FAFF" stopOpacity="0.95" /><stop offset="1" stopColor="#A78BFA" stopOpacity="0" /></radialGradient>
        <linearGradient id={`${id}blade`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#8A92A1" /><stop offset="0.55" stopColor="#4B5261" /><stop offset="1" stopColor="#363C49" /></linearGradient>
        <linearGradient id={`${id}beam`} gradientUnits="userSpaceOnUse" x1="0" x2="8"><stop stopColor="#E8FDFF" /><stop offset="0.15" stopColor={PRISM[0]} /><stop offset="0.5" stopColor={PRISM[1]} /><stop offset="1" stopColor="#E5B45C" /></linearGradient>
        <linearGradient id={`${id}rim`} x1="0" y1="0" x2="1" y2="1"><stop offset="0.1" stopColor={alarm ? "#EF4444" : PRISM[0]} /><stop offset="0.5" stopColor={alarm ? "#EF4444" : PRISM[1]} /><stop offset="0.9" stopColor={alarm ? "#EF4444" : "#E5B45C"} /></linearGradient>
        <linearGradient id={`${id}gold`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#F0D09A" /><stop offset="0.5" stopColor="#C89B4B" /><stop offset="1" stopColor="#7A5A22" /></linearGradient>
        <linearGradient id={`${id}metal`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#B9BFCA" /><stop offset="0.3" stopColor="#6D7482" /><stop offset="1" stopColor="#2A2E3A" /></linearGradient>
        <linearGradient id={`${id}ring`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#C9CED8" /><stop offset="0.45" stopColor="#6F7683" /><stop offset="1" stopColor="#A3A9B5" /></linearGradient>
      </defs>

      {mode === "hero" && (
        <g>
          <ellipse cy="2.92" rx="1.95" ry="0.3" fill={`url(#${id}metal)`} /><ellipse cy="2.84" rx="1.95" ry="0.3" fill="#4A505E" /><ellipse cy="2.84" rx="1.7" ry="0.255" fill="#20232E" stroke="#F3CB80" strokeWidth="0.035" />
        </g>
      )}
      {portal && (
        <g>
          <path d="M-1.65 2.94 L-1.28 1.98 H1.28 L1.65 2.94Z" fill={`url(#${id}metal)`} /><path d="M-2.2 2.94 H2.2 L2.28 3.02 V3.16 H-2.28 V3.02Z" fill={`url(#${id}metal)`} /><path d="M-2.2 3.05H2.2" stroke="#C89B4B" strokeWidth="0.025" />
        </g>
      )}
      {!portal && <circle r="3.2" fill={`url(#${id}halo)`} />}
      <circle r="1.8" fill="#0C0A16" />
      <g clipPath={`url(#${id}clip)`}>
        {portal ? <circle className="gate-core" r="1.74" stroke={`url(#${id}rim)`} strokeWidth="0.09" fill="#0B0D18" /> : <g className="gate-core">
          <circle r="1.75" fill={`url(#${id}core)`} />
          <circle className="gate-warm" r="1.75" fill={`url(#${id}warm)`} opacity={warm && !alarm ? 0.8 : 0} />
          <g className="gate-swirl">{ring(4).map((i) => <circle key={i} cx="0.86" r="0.95" fill={`url(#${id}tint${i})`} transform={`rotate(${i * 90})`} />)}</g>
          <g className="gate-swirl" strokeWidth="0.05" strokeLinecap="round">
            {ring(16).map((i) => <path key={i} d="M0.12 0 C0.5 0.42 0.95 0.34 1.72 -0.2" stroke={prism[i % 4]} opacity={i % 2 ? 0.85 : 0.5} transform={`rotate(${i * 22.5})`} />)}
          </g>
          <g className="gate-swirl" stroke="#fff" strokeWidth="0.012" strokeLinecap="round">
            {ring(24).map((i) => <path key={i} d="M0.16 0 C0.44 0.3 0.9 0.44 1.7 0.1" opacity={i % 3 ? 0.35 : 0.8} transform={`rotate(${i * 15})`} />)}
          </g>
          <circle className={shot ? "gate-hot" : ""} key={shot?.stage} r="0.62" fill={`url(#${id}hot)`} opacity="0.9" />
        </g>}
        {ring(BLADES).map(blade)}
        {/* Each blade lies over the one before, so the last would lie over the first. Drawing the first ones again there closes the circle. */}
        <g clipPath={`url(#${id}seam)`}>{ring(3).map(blade)}</g>
      </g>
      <circle r="1.87" stroke={`url(#${id}ring)`} strokeWidth="0.25" />
      <g className="gate-inner" strokeWidth="0.02" strokeLinecap="round">
        {RUNES.map((strokes, i) => (
          <path key={i} className="gate-rune" stroke={color} style={{ "--i": i } as CSSProperties} transform={`rotate(${i * 15}) translate(0 -1.87) scale(0.1 -0.1)`}
            vectorEffect="none" strokeWidth="0.2" d={strokes.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join("")} />
        ))}
      </g>
      <circle r="2.17" stroke={`url(#${id}ring)`} strokeWidth="0.26" />
      <g className="gate-outer"><circle r="2.31" stroke="#565D6B" strokeWidth="0.06" strokeDasharray="0.05 0.0709" /></g>
      {mode && ring(CLAMPS).map((i) => <path key={i} d="M2.06 -0.17 H2.36 L2.41 -0.12 V0.12 L2.36 0.17 H2.06 L2.01 0.12 V-0.12Z" fill={`url(#${id}gold)`} stroke="#5E4416" strokeWidth="0.015" transform={`rotate(${(i + 0.5) * (360 / CLAMPS)})`} />)}
      <circle className="gate-rim" r="2.03" stroke={color} strokeWidth="0.03" />
      {/* One lit mark for each character, up to the 15 a password needs. */}
      <g style={{ transform: `rotate(${lit * 6}deg)` }} className="gate-notches" strokeWidth="0.03" strokeLinecap="round">
        {ring(NOTCHES).map((i) => <path key={i} d="M2.12 0H2.22" transform={`rotate(${-90 - i * 24})`} stroke={i < lit ? "#FFDF9A" : "#6B7280"} />)}
      </g>
      {beam && !alarm && (
        <g className="gate-warm" strokeLinecap="round">
          <path d="M0 0H14" stroke={`url(#${id}beam)`} strokeWidth="0.16" opacity="0.25" /><path d="M0 0H14" stroke={`url(#${id}beam)`} strokeWidth="0.035" />
          <ellipse cx="2.9" rx="0.42" ry="0.62" stroke={`url(#${id}beam)`} strokeWidth="0.03" />
        </g>
      )}
      {state === "checking" && <path className="gate-scan" d="M2.03 0 A2.03 2.03 0 0 0 0 -2.03" stroke="#FFF1CF" strokeWidth="0.05" strokeLinecap="round" />}
      {shot?.stage === "ignition" && (
        <g className="gate-draw" strokeWidth="0.03" strokeLinecap="round">{ring(20).map((i) => <path key={i} d="M2.5 0 C1.9 0.9 1.1 0.9 0.5 0.1" stroke={prism[i % 4]} transform={`rotate(${i * 18})`} />)}</g>
      )}
      {shot && shot.stage !== "ignition" && (
        <>
          {/* The beam comes straight at the viewer here, so it is a burst: rays, a white heart, and rings that run outward. */}
          <g className="gate-rays">{ring(28).map((i) => <path key={i} d={`M0.2 -0.02 L${i % 3 ? 2.5 : 3.3} -${i % 2 ? 0.07 : 0.13} V${i % 2 ? 0.07 : 0.13} L0.2 0.02Z`} fill={prism[i % 4]} opacity={i % 2 ? 0.5 : 0.75} transform={`rotate(${i * (360 / 28) + (i % 5)})`} />)}</g>
          <circle className="gate-hot" r="1.5" fill={`url(#${id}hot)`} />
          {ring(3).map((i) => <circle key={i} className="gate-wave" r="1.3" stroke={prism[i]} strokeWidth="0.07" style={{ animationDelay: `${i * 110}ms` }} />)}
        </>
      )}
    </svg>
  );
}

const Drawing = with2dFallback(() => import("./aperture-scene"), FlatAperture);

interface GateProps extends Omit<ApertureProps, "shot"> {
  /** Each new number fires the whole sequence once, and then the gate goes back to its state. */
  pulse?: number;
  className?: string;
}

/** Fills its parent, which sets the size. Decoration only: the page always says the same thing in words. */
export function Aperture({ className = "", pulse = 0, ...props }: GateProps) {
  const shot = useFire(props.state === "open", pulse, useFlat().still);
  return (
    <div aria-hidden className={`relative ${className}`} data-testid="aperture" data-state={props.state} data-stage={shot?.stage} data-charge={props.charge ?? 0} data-warm={props.warm || undefined}>
      <Drawing {...props} shot={shot} />
    </div>
  );
}
