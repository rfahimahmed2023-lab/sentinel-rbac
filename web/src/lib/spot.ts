/** Tells the card under the cursor where the cursor is. The sheen on its border is drawn in styles.css. */
export function trackSpot() {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  let frame = 0;
  const follow = ({ target, clientX, clientY }: PointerEvent) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const card = target instanceof Element ? target.closest<HTMLElement>(".spot") : null;
      if (!card) return;
      const { left, top } = card.getBoundingClientRect();
      card.style.setProperty("--x", `${clientX - left}px`);
      card.style.setProperty("--y", `${clientY - top}px`);
    });
  };
  document.addEventListener("pointermove", follow, { passive: true });
  return () => { cancelAnimationFrame(frame); document.removeEventListener("pointermove", follow); };
}
