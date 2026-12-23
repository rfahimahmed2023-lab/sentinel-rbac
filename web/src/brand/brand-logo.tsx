import { artImage } from "./art";

const BLADES = 6;

/** The Heimdall mark: a watching aperture. Replace it with src/brand/art/heimdall-crest.svg. */
export function BrandLogo({ size = 24, withName = false }: { size?: number; withName?: boolean }) {
  const custom = artImage("heimdall-crest");
  return (
    <span className="inline-flex items-center gap-2.5">
      {custom ? <img src={custom} width={size} height={size} alt={withName ? "" : "Heimdall"} /> : (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#C8A96A" strokeWidth="1.4"
          role={withName ? undefined : "img"} aria-hidden={withName || undefined} aria-label={withName ? undefined : "Heimdall"}>
          <circle cx="12" cy="12" r="10.5" />
          {Array.from({ length: BLADES }, (_, i) => (
            <path key={i} d="M12 1.5 L15.9 14.2" transform={`rotate(${(360 / BLADES) * i} 12 12)`} strokeLinecap="round" />
          ))}
        </svg>
      )}
      {withName && <span className="text-[15px] font-semibold tracking-[-0.01em]">Heimdall</span>}
    </span>
  );
}
