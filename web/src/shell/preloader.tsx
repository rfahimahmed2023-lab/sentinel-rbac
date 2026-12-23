import { useEffect, useState } from "react";
import { BrandLogo } from "../brand/brand-logo";
import { useFlat } from "../lib/motion";

const KEY = "heimdall.boot"; // Says that this tab has seen the intro. Nothing else goes into session storage.
const BOOT_MS = 1100; // 0.85 s of sweep and a short fade.

/** The first screen of a visit. It only covers the page, which loads and works underneath. */
export function Preloader() {
  const { still } = useFlat();
  const [shown, setShown] = useState(() => !still && !sessionStorage.getItem(KEY));
  useEffect(() => {
    sessionStorage.setItem(KEY, "seen");
    const timer = setTimeout(() => setShown(false), BOOT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  const word = "font-display text-[clamp(28px,10vw,150px)] leading-none font-extrabold tracking-[-0.04em]";
  return (
    <div className="boot pointer-events-none fixed inset-0 z-[70] flex flex-col items-center justify-center bg-canvas" data-testid="preloader" data-live aria-hidden>
      {["top-5 left-5", "top-5 right-5", "bottom-5 left-5", "bottom-5 right-5"].map((corner) => (
        <span key={corner} className={`absolute size-5 text-gold ${corner} before:absolute before:inset-x-0 before:top-1/2 before:h-px before:bg-current after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-current`} />
      ))}
      <BrandLogo size={36} />
      <div className="relative mt-6">
        <div className={`${word} boot-hollow`}>HEIMDALL</div>
        <div className={`${word} boot-solid absolute inset-0 text-ink`}>HEIMDALL</div>
      </div>
      <div className="mt-8 flex items-center gap-4">
        <span className="data text-muted">[ BIFROST_GATE ]</span>
        <span className="h-0.5 w-28 overflow-hidden rounded-full bg-active"><span className="boot-bar block h-full bg-gold" /></span>
      </div>
    </div>
  );
}
