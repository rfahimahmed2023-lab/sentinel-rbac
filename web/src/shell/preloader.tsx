import { useEffect, useState } from "react";
import { BrandLogo } from "../brand/brand-logo";
import { useFlat } from "../lib/motion";

const KEY = "heimdall.boot"; // Says that this tab has seen the intro. Nothing else goes into session storage.
const BOOT_MS = 950; // The sights lock at 0.42 s, the iris has opened at 0.7 s, and then the page takes over.

/** The openings of the iris, from the inside out. Each starts a moment after the one before. */
const RINGS = ["size-[32%] border-2 border-champagne", "size-[54%] border-[6px] border-double border-champagne/60", "size-[77%] border border-champagne/70", "size-full border-2 border-champagne/45"];

/** The first screen of a visit. It only covers the page, which loads and works underneath. Only transform and opacity move. */
export function Preloader() {
  const { still } = useFlat();
  const [shown, setShown] = useState(() => !still && !sessionStorage.getItem(KEY));
  useEffect(() => {
    sessionStorage.setItem(KEY, "seen");
    const timer = setTimeout(() => setShown(false), BOOT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="boot pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-canvas" data-testid="preloader" data-live aria-hidden>
      <span className="boot-ring absolute size-[min(120vmin,860px)] rounded-full bg-[image:var(--gate-aura)]" />
      <div className="boot-stage relative flex size-[min(78vmin,560px)] items-center justify-center">
        {RINGS.map((ring, i) => <span key={ring} className={`boot-ring absolute rounded-full ${ring}`} style={{ animationDelay: `${i * 70}ms` }} />)}
        <span className="boot-sight absolute inset-0 text-champagne">
          {["-top-[5%] left-1/2 h-[16%] w-[3px] -ml-[1.5px]", "-bottom-[5%] left-1/2 h-[16%] w-[3px] -ml-[1.5px]", "-left-[5%] top-1/2 w-[16%] h-[3px] -mt-[1.5px]", "-right-[5%] top-1/2 w-[16%] h-[3px] -mt-[1.5px]"].map((hair) => <span key={hair} className={`absolute bg-current ${hair}`} />)}
        </span>
        <span className="boot-crest"><BrandLogo size={52} /></span>
      </div>
    </div>
  );
}
