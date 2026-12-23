import { Component, type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { useFlat } from "../lib/motion";

class Fallback extends Component<{ to: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() { return this.state.failed ? this.props.to : this.props.children; }
}

/** Shows the drawing at once, and the 3D version once it has loaded. Keeps the drawing if 3D is off or fails. */
export function with2dFallback<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>, Flat: ComponentType<Props>) {
  const Scene = lazy(load);
  return function Drawing(props: Props) {
    const { flat } = useFlat();
    const drawing = <Flat {...props} />;
    return flat ? drawing : <Fallback to={drawing}><Suspense fallback={drawing}><Scene {...props} /></Suspense></Fallback>;
  };
}
