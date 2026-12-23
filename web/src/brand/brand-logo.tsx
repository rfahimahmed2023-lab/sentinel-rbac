import { useId } from "react";
import { artImage } from "./art";

/**
 * A gold horned helmet before a gate with an arch, in a double-edged shield. The same shapes are in
 * src/brand/art/heimdall-crest.svg and public/favicon.svg, and a test compares them.
 */
export const CREST = {
  shield: "M24 2.2 42.6 8V22.6C42.6 33.6 35.1 41.6 24 45.8 12.9 41.6 5.4 33.6 5.4 22.6V8Z",
  rim: "M24 5.6 39.6 10.4V22.6C39.6 31.9 33.4 38.7 24 42.5 14.6 38.7 8.4 31.9 8.4 22.6V10.4Z",
  gate: "M12.6 31.4V22.4A11.4 11.4 0 0 1 35.4 22.4V31.4M14.8 33.8V22.4A9.2 9.2 0 0 1 33.2 22.4V33.8M31.97 17.80L33.87 16.70M28.60 14.43L29.70 12.53M24.00 13.20L24.00 11.00M19.40 14.43L18.30 12.53M16.03 17.80L14.13 16.70",
  horns: "M17.6 24.6C12.4 24 9.9 18.2 11.5 11.4 12.9 15.8 15.4 17.9 19.4 18.3ZM30.4 24.6C35.6 24 38.1 18.2 36.5 11.4 35.1 15.8 32.6 17.9 28.6 18.3Z",
  helmet: "M16.4 24.8C16.4 19.4 19.4 15.6 24 14.2 28.6 15.6 31.6 19.4 31.6 24.8V33.4L27.4 37.4V30.2L30 27.6 25.5 26.9V34.2L24 36.2 22.5 34.2V26.9L18 27.6 20.6 30.2V37.4L16.4 33.4Z",
  lines: "M24 14.2V24.4M16.6 23.3C21 21.9 27 21.9 31.4 23.3M19.9 17.6C19.2 19 18.9 20.6 18.9 22.4M28.1 17.6C28.8 19 29.1 20.6 29.1 22.4",
};

/** The Heimdall crest and name. The crest shows src/brand/art/heimdall-crest.svg, so an export from Illustrator under that name replaces it. */
export function BrandLogo({ size = 24, withName = false }: { size?: number; withName?: boolean }) {
  const id = useId();
  const file = artImage("heimdall-crest");
  return (
    <span className="inline-flex items-center gap-2.5">
      {file ? <img src={file} width={size} height={size} alt={withName ? "" : "Heimdall"} className="shrink-0" /> : (
        <svg width={size} height={size} viewBox="0 0 48 48" fill="none" strokeLinejoin="round" className="shrink-0"
          role={withName ? undefined : "img"} aria-hidden={withName || undefined} aria-label={withName ? undefined : "Heimdall"}>
          <defs><linearGradient id={id} x1="12" y1="8" x2="36" y2="42" gradientUnits="userSpaceOnUse"><stop stopColor="#F6DDA4" /><stop offset=".45" stopColor="#E5B45C" /><stop offset="1" stopColor="#B58E4C" /></linearGradient></defs>
          <path d={CREST.shield} fill="#10121E" stroke={`url(#${id})`} strokeWidth="2.2" /><path d={CREST.rim} stroke="#E5B45C" strokeOpacity=".55" strokeWidth=".7" /><path d={CREST.gate} stroke="#E5B45C" strokeOpacity=".8" strokeWidth=".8" />
          <path d={CREST.horns} fill="#F4E3BD" stroke="#10121E" strokeWidth=".9" /><path d={CREST.helmet} fill={`url(#${id})`} stroke="#10121E" strokeWidth=".9" /><path d={CREST.lines} stroke="#10121E" strokeWidth=".8" strokeLinecap="round" />
        </svg>
      )}
      {withName && <span className="wordmark">Heimdall</span>}
    </span>
  );
}
