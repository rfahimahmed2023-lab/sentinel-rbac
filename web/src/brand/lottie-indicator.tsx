import { CircleCheck, CircleX, LoaderCircle, LockKeyhole, LockKeyholeOpen, MailCheck } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import type { ApertureState } from "../three/aperture";
import { useFlat } from "../lib/motion";
import { artAnimation } from "./art";

const Player = lazy(() => import("./lottie-player"));

type Shown = Exclude<ApertureState, "idle">;
const DRAWN: Record<Shown, ReactNode> = {
  checking: <LoaderCircle className="size-full animate-spin text-gold" />,
  verified: <CircleCheck className="size-full text-verified" />,
  open: <LockKeyholeOpen className="size-full text-gold" />,
  armed: <MailCheck className="size-full text-gold" />,
  denied: <CircleX className="size-full text-threat" />,
  locked: <LockKeyhole className="size-full text-threat" />,
};
const FILE: Partial<Record<Shown, string>> = { open: "bifrost-unlock", verified: "chain-verified", locked: "tamper-alert" };

/** Plays the animation in src/brand/art for this state if there is one, and shows a drawn icon otherwise. The player loads only when needed. */
export function LottieIndicator({ state, size = 20 }: { state: Shown; size?: number }) {
  const { flat } = useFlat();
  const [animation, setAnimation] = useState<object | null>(null);
  const load = flat ? undefined : artAnimation(FILE[state] ?? "");

  useEffect(() => {
    if (!load) return;
    let current = true;
    load().then((file) => { if (current) setAnimation(file); }).catch(() => undefined);
    return () => { current = false; setAnimation(null); };
  }, [load]);

  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden>
      {animation ? <Suspense fallback={DRAWN[state]}><Player animation={animation} loop={false} /></Suspense> : DRAWN[state]}
    </span>
  );
}
