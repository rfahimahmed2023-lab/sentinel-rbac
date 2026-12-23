import { MotionConfig } from "motion/react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useMediaQuery } from "./hooks";

const KEY = "heimdall.view"; // A display preference. Nothing about the session is ever stored.
const FlatContext = createContext<{ flat: boolean; still: boolean; setFlat: (flat: boolean) => void }>({ flat: true, still: true, setFlat: () => {} });

const canDraw3d = (() => {
  let answer: boolean | undefined;
  return () => (answer ??= Boolean(document.createElement("canvas").getContext("webgl2")));
})();

/**
 * "Flat" swaps 3D for drawings and holds the page still: by choice, by system setting, or without WebGL.
 * The drawings themselves still move, unless the system asks for reduced motion. Then "still" is true as well.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  const [chosen, setChosen] = useState(() => localStorage.getItem(KEY));
  const systemReduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const flat = !canDraw3d() || (chosen ? chosen === "2d" : systemReduced);

  const still = systemReduced && chosen !== "3d";

  useEffect(() => { document.documentElement.dataset.motion = still ? "reduced" : flat ? "calm" : "full"; }, [flat, still]);

  function setFlat(next: boolean) {
    localStorage.setItem(KEY, next ? "2d" : "3d");
    setChosen(next ? "2d" : "3d");
  }
  return (
    <FlatContext value={{ flat, still, setFlat }}>
      <MotionConfig reducedMotion={flat ? "always" : "never"}>{children}</MotionConfig>
    </FlatContext>
  );
}

export const useFlat = () => useContext(FlatContext);
export const can3d = canDraw3d;
