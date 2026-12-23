import { MotionConfig } from "motion/react";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { useMediaQuery } from "./hooks";

const FlatContext = createContext({ flat: true, still: true });

const canDraw3d = (() => {
  let answer: boolean | undefined;
  return () => (answer ??= Boolean(document.createElement("canvas").getContext("webgl2")));
})();

/**
 * Everyone gets 3D and motion. "Flat" swaps 3D for drawings, where the browser has no WebGL or the system asks for
 * reduced motion. "Still" is that wish alone, and then nothing moves at all.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const flat = still || !canDraw3d();
  useEffect(() => { document.documentElement.dataset.motion = still ? "reduced" : "full"; }, [still]);
  return <FlatContext value={{ flat, still }}><MotionConfig reducedMotion={still ? "always" : "never"}>{children}</MotionConfig></FlatContext>;
}

export const useFlat = () => useContext(FlatContext);
