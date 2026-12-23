import { CircleCheck, LoaderCircle, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFlat } from "../lib/motion";
import { artAnimation } from "./art";

const DRAWN = {
  checking: <LoaderCircle className="size-full animate-spin text-gold" />,
  verified: <CircleCheck className="size-full text-verified" />,
  locked: <LockKeyhole className="size-full text-threat" />,
};

/** Shows src/brand/art/<state>.json if it exists, and a drawn icon otherwise. The player loads only when needed. */
export function LottieIndicator({ state, size = 20 }: { state: keyof typeof DRAWN; size?: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const { flat } = useFlat();
  const load = flat ? undefined : artAnimation(state);

  useEffect(() => {
    if (!load) return;
    let stopped = false;
    let stop = () => {};
    // The light player has no support for expressions, so an animation file cannot run code.
    void Promise.all([import("lottie-web/build/player/lottie_light"), load()]).then(([player, animationData]) => {
      if (stopped || !box.current) return;
      const animation = player.default.loadAnimation({ container: box.current, animationData, loop: state === "checking" });
      setPlaying(true);
      stop = () => animation.destroy();
    }).catch(() => undefined);
    return () => { stopped = true; stop(); setPlaying(false); };
  }, [load, state]);

  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden>
      <span ref={box} className="absolute inset-0" />
      {!playing && DRAWN[state]}
    </span>
  );
}
