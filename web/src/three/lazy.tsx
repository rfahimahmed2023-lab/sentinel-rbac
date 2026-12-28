import { Component, type ComponentType, lazy, type ReactNode, type RefObject, Suspense, useEffect, useRef, useState } from "react";
import { useFlat } from "../lib/motion";

class Fallback extends Component<{ to: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() { return this.state.failed ? this.props.to : this.props.children; }
}

/** True once the drawing is near the window and the browser has a moment to spare, so 3D never competes with the first paint. */
function useCalmMoment(box: RefObject<HTMLElement | null>, wanted: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!wanted || ready) return;
    let cancel = () => {};
    const whenIdle = () => {
      if (typeof requestIdleCallback === "function") { const id = requestIdleCallback(() => setReady(true), { timeout: 1500 }); cancel = () => cancelIdleCallback(id); }
      else { const id = setTimeout(() => setReady(true), 200); cancel = () => clearTimeout(id); } // Safari.
    };
    const observer = new IntersectionObserver(([entry]) => { if (entry!.isIntersecting) { observer.disconnect(); whenIdle(); } }, { rootMargin: "200px" });
    observer.observe(box.current!);
    return () => { observer.disconnect(); cancel(); };
  }, [box, wanted, ready]);
  return ready;
}

/** Shows the drawing at once, and the 3D version once it is wanted and has loaded. Keeps the drawing if 3D is off or fails. */
export function with2dFallback<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>, Flat: ComponentType<Props>) {
  const Scene = lazy(load);
  return function Drawing(props: Props) {
    const { flat } = useFlat();
    const box = useRef<HTMLSpanElement>(null);
    const ready = useCalmMoment(box, !flat);
    const drawing = <Flat {...props} />;
    if (flat) return drawing;
    if (!ready) return <><span ref={box} className="pointer-events-none absolute inset-0" />{drawing}</>;
    return <Fallback to={drawing}><Suspense fallback={drawing}><Scene {...props} /></Suspense></Fallback>;
  };
}
