import { Volume2, VolumeX } from "lucide-react";
import { useFlat } from "../lib/motion";
import { useSound } from "../lib/sound";
import { IconButton } from "./button";

/** Not there when the system asks for less motion, because then there is no sound to switch. */
export function SoundToggle({ className }: { className?: string }) {
  const { on, toggle } = useSound();
  const { still } = useFlat();
  const Icon = on ? Volume2 : VolumeX;
  return !still && <IconButton label={on ? "Mute sounds" : "Turn sounds on"} onClick={toggle} {...(className && { className })}><Icon className="size-[18px]" aria-hidden /></IconButton>;
}
