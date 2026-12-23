import { useId } from "react";
import { with2dFallback } from "./lazy";

/**
 * idle: waiting. checking: the server is working. verified: the chain is intact. open: signed in.
 * armed: a confirmation email is on its way. denied: refused once. locked: locked out, or tampering found.
 */
export type ApertureState = "idle" | "checking" | "verified" | "open" | "armed" | "denied" | "locked";
export interface ApertureProps {
  state: ApertureState;
  /** Characters typed into a password field, up to NOTCHES. The ring moves on by one for each. */
  charge?: number;
}

export const NOTCHES = 15;
/** How long the gate takes to open after signing in. */
export const GATE_MS = 800;
export const BLADES = 9;

export const APERTURE_COLOR: Record<ApertureState, string> = {
  idle: "#C8A96A", checking: "#D8BC82", verified: "#10B981", open: "#D8BC82", armed: "#C8A96A", denied: "#EF4444", locked: "#EF4444",
};
const CLOSED: Record<ApertureState, number> = { idle: 0.42, checking: 0.62, verified: 0.2, open: -1.5, armed: 0.3, denied: 1, locked: 1 };
/** How far each blade swings in: 1 is shut, 0 is open, and below 0 it leaves the opening completely. */
export const closedness = (state: ApertureState, charge = 0) => CLOSED[state] - (state === "idle" && charge >= NOTCHES ? 0.16 : 0);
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
export function FlatAperture({ state, charge = 0 }: ApertureProps) {
  const id = useId();
  const color = APERTURE_COLOR[state];
  const lit = Math.min(charge, NOTCHES);
  const turn = `rotate(${bladeAngle(closedness(state, charge))}rad)`;
  const blade = (i: number) => (
    <g key={i} transform={`rotate(${(-360 / BLADES) * i}) translate(${PIVOT} 0) scale(1 -1)`}>
      <path className="gate-blade" d={BLADE} fill={`url(#${id}blade)`} stroke="#3A404B" strokeWidth="0.012" style={{ transform: turn }} />
    </g>
  );
  return (
    <svg viewBox="-2.5 -2.5 5 5" className="gate absolute inset-0 m-auto h-full max-h-[620px] w-full max-w-[620px] p-[2%]" fill="none" aria-hidden data-state={state} data-live>
      <defs>
        <clipPath id={`${id}seam`}><path d="M0 0 L3 0.8 V-6 H1.4Z" /></clipPath>
        <clipPath id={`${id}clip`}><circle r="1.76" /></clipPath>
        <radialGradient id={`${id}core`}>
          <stop offset="0" stopColor={state === "open" ? "#F6EFD9" : color} /><stop offset="0.35" stopColor={color} stopOpacity="0.5" />
          <stop offset="0.7" stopColor={state === "open" ? "#8FD8E8" : color} stopOpacity="0.14" /><stop offset="1" stopColor={color} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}blade`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#262B34" /><stop offset="0.55" stopColor="#14171C" /><stop offset="1" stopColor="#0E1014" /></linearGradient>
        <linearGradient id={`${id}ring`} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#3A404B" /><stop offset="0.45" stopColor="#1A1D23" /><stop offset="1" stopColor="#2B3038" /></linearGradient>
      </defs>

      <circle r="1.8" fill="#07080A" />
      <g clipPath={`url(#${id}clip)`}>
        <g className="gate-core">
          <circle r="1.75" fill={`url(#${id}core)`} />
          <g className="gate-swirl" stroke={color} strokeWidth="0.014" strokeLinecap="round">
            {ring(18).map((i) => <path key={i} d="M0.1 0 C0.5 0.34 0.9 0.3 1.7 -0.12" opacity={i % 3 ? 0.3 : 0.75} transform={`rotate(${i * 20})`} />)}
          </g>
        </g>
        {ring(BLADES).map(blade)}
        {/* Each blade lies over the one before, so the last would lie over the first. Drawing the first ones again there closes the circle. */}
        <g clipPath={`url(#${id}seam)`}>{ring(3).map(blade)}</g>
      </g>
      <circle r="1.87" stroke={`url(#${id}ring)`} strokeWidth="0.21" />
      <g className="gate-inner" stroke="#5B6270" strokeWidth="0.014">{ring(72).map((i) => <path key={i} d={`M${i % 6 ? 1.88 : 1.82} 0H1.93`} transform={`rotate(${i * 5})`} />)}</g>
      <circle r="2.17" stroke={`url(#${id}ring)`} strokeWidth="0.26" />
      <g className="gate-outer"><circle r="2.31" stroke="#2E3440" strokeWidth="0.06" strokeDasharray="0.05 0.0709" /></g>
      <circle className="gate-rim" r="2.03" stroke={color} strokeWidth="0.022" />
      {/* One lit mark for each character, up to the 15 a password needs. */}
      <g style={{ transform: `rotate(${lit * 6}deg)` }} className="gate-notches" strokeWidth="0.03" strokeLinecap="round">
        {ring(NOTCHES).map((i) => <path key={i} d="M2.12 0H2.22" transform={`rotate(${-90 - i * 24})`} stroke={i < lit ? "#D8BC82" : "#3A404B"} />)}
      </g>
      {state === "checking" && <path className="gate-scan" d="M2.03 0 A2.03 2.03 0 0 0 0 -2.03" stroke="#F0DDB0" strokeWidth="0.04" strokeLinecap="round" />}
      {state === "open" && <circle className="gate-wave" r="1" stroke="#8FD8E8" strokeWidth="0.03" />}
    </svg>
  );
}

const Drawing = with2dFallback(() => import("./aperture-scene"), FlatAperture);

/** Fills its parent, which sets the size. Decoration only: the page always says the same thing in words. */
export function Aperture({ className = "", ...props }: ApertureProps & { className?: string }) {
  return <div aria-hidden className={`relative ${className}`} data-testid="aperture" data-state={props.state} data-charge={props.charge ?? 0}><Drawing {...props} /></div>;
}
