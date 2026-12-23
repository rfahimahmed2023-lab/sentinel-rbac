import { useLottieLight } from "lottie-react";

/**
 * The light player has no support for expressions, so an animation file cannot run code.
 * The hook, because the ready-made component adds an inline style sheet, which the Content Security Policy blocks.
 */
export default function LottiePlayer({ animation, loop }: { animation: object; loop: boolean }) {
  const { setDisplayRef } = useLottieLight({ src: animation, autoplay: true, loop });
  return <span ref={setDisplayRef} className="absolute inset-0" />;
}
