import { with2dFallback } from "./lazy";

export type ApertureState = "idle" | "checking" | "verified" | "locked";
export interface ApertureProps { state: ApertureState }

export const APERTURE_COLOR: Record<ApertureState, string> = {
  idle: "#C8A96A", checking: "#D8BC82", verified: "#10B981", locked: "#EF4444",
};
export const BLADES = 9;
/** How far each blade swings in: 0 is open, 1 is shut. */
export const CLOSED: Record<ApertureState, number> = { idle: 0.34, checking: 0.6, verified: 0.05, locked: 1 };

/** The same iris as the 3D one, seen from the front. Also what shows while 3D loads. */
export function FlatAperture({ state }: ApertureProps) {
  const color = APERTURE_COLOR[state];
  const opening = 34 * (1 - CLOSED[state]) + 3;
  const point = (radius: number, turn: number) => {
    const angle = (turn / BLADES) * 2 * Math.PI;
    return `${(100 + radius * Math.cos(angle)).toFixed(2)} ${(100 + radius * Math.sin(angle)).toFixed(2)}`;
  };
  return (
    <svg viewBox="0 0 200 200" className="absolute inset-0 m-auto h-full max-h-[560px] w-full max-w-[560px] p-[4%]" fill="none" aria-hidden data-state={state}>
      <circle cx="100" cy="100" r="94" stroke="#1F232B" strokeWidth="8" />
      <circle cx="100" cy="100" r="86" stroke={color} strokeWidth="0.8" />
      <circle cx="100" cy="100" r="94" stroke="#2E3440" strokeWidth="3" strokeDasharray="1 8.84" />
      <circle cx="100" cy="100" r="77" fill="#0B0D11" stroke="#2E3440" strokeWidth="1" />
      {Array.from({ length: BLADES }, (_, i) => (
        <path key={i} d={`M${point(76, i)} A76 76 0 0 1 ${point(76, i + 1)} L${point(opening, i + 2.6)} L${point(opening, i + 1.6)} Z`}
          fill={i % 2 ? "#12151A" : "#171B21"} stroke="#2E3440" strokeWidth="0.7" strokeLinejoin="round" />
      ))}
      <circle cx="100" cy="100" r={Math.max(1.5, opening * 0.55)} stroke={color} strokeWidth="1.2" />
    </svg>
  );
}

const Drawing = with2dFallback(() => import("./aperture-scene"), FlatAperture);

/** Fills its parent, which sets the size. Decoration only: the page always says the same thing in words. */
export function Aperture({ state, className = "" }: ApertureProps & { className?: string }) {
  return <div aria-hidden className={`relative ${className}`} data-testid="aperture" data-state={state}><Drawing state={state} /></div>;
}
