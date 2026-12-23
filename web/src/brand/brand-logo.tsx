import { useId } from "react";
import { artImage } from "./art";

/** A gold horned helmet in a shield. The same shapes are in src/brand/art/heimdall-crest.svg and public/favicon.svg, and a test compares them. */
export const CREST = {
  shield: "M12 1.2 21.4 4.1V11.4C21.4 16.9 17.6 20.9 12 22.8 6.4 20.9 2.6 16.9 2.6 11.4V4.1Z",
  horns: "M8.3 12.4C5.2 12.2 3.7 9 4.8 5 5.7 7.6 7.2 8.7 9.5 8.9ZM15.7 12.4C18.8 12.2 20.3 9 19.2 5 18.3 7.6 16.8 8.7 14.5 8.9Z",
  helmet: "M7.7 12.2C7.7 9.2 9.4 7.1 12 6.4 14.6 7.1 16.3 9.2 16.3 12.2V16.8L13.8 19V15.2L15.2 13.9 12.8 13.5V17L12 18 11.2 17V13.5L8.8 13.9 10.2 15.2V19L7.7 16.8Z",
};

/** The Heimdall crest. It shows src/brand/art/heimdall-crest.svg, so an export from Illustrator under that name replaces it. */
export function BrandLogo({ size = 24, withName = false }: { size?: number; withName?: boolean }) {
  const id = useId();
  const file = artImage("heimdall-crest");
  return (
    <span className="inline-flex items-center gap-2.5">
      {file ? <img src={file} width={size} height={size} alt={withName ? "" : "Heimdall"} className="shrink-0" /> : (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="shrink-0"
          role={withName ? undefined : "img"} aria-hidden={withName || undefined} aria-label={withName ? undefined : "Heimdall"}>
          <defs><linearGradient id={id} x1="6" y1="5" x2="18" y2="20" gradientUnits="userSpaceOnUse"><stop stopColor="#F0C878" /><stop offset=".5" stopColor="#E5B45C" /><stop offset="1" stopColor="#C89B4B" /></linearGradient></defs>
          <path d={CREST.shield} fill="#10121E" stroke="#C89B4B" strokeWidth="1.6" strokeLinejoin="round" /><path d={CREST.horns} fill="#F4E3BD" /><path d={CREST.helmet} fill={`url(#${id})`} />
        </svg>
      )}
      {withName && <span className="font-display text-[19px] font-bold tracking-[-0.02em]">Heimdall</span>}
    </span>
  );
}
