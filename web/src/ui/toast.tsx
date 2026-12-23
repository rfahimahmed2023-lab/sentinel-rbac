import { X } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./button";

const SHOWN_MS = 9000;

/** A short message over the page. It leaves by itself, and is read out at once. */
export function Toast({ icon, title, children, action, onClose }: { icon: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode; onClose: () => void }) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const timer = setTimeout(() => close(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, []);
  // Outside of the glass bars. An element with a backdrop filter would hold the message inside itself.
  return createPortal(
    <div role="alert" className="liquid-glass liquid-solid dialog-in fixed inset-x-4 bottom-[max(16px,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-[520px] items-start gap-3.5 rounded-[22px] p-4 text-ink sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[520px]">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title}</p>
        {children && <p className="mt-0.5 text-cell text-muted">{children}</p>}
        {action && <div className="mt-3">{action}</div>}
      </div>
      <IconButton label="Dismiss" className="-mt-1.5 -mr-1.5" onClick={onClose}><X className="size-4" /></IconButton>
    </div>,
    document.body,
  );
}
