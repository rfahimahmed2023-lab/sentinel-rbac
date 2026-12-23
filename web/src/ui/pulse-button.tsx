import { Zap } from "lucide-react";
import { useFlat } from "../lib/motion";
import { buttonStyle } from "./button";

/** Fires the gate for the fun of it. There is nothing to fire when the system asks for no motion. */
export function PulseButton({ onFire }: { onFire: () => void }) {
  const { still } = useFlat();
  return !still && (
    <button type="button" onClick={onFire} className={buttonStyle("glass", "rounded-full! px-5")}><Zap className="size-4 text-gold" aria-hidden />Fire Bifrost Pulse</button>
  );
}
