import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button, IconButton } from "./button";
import { ErrorNote } from "./states";

const SHAPES = {
  dialog: "dialog-in m-auto w-[calc(100%-32px)] max-w-[500px] rounded-dialog border max-h-[calc(100dvh-32px)]",
  drawer: "drawer-in ml-auto mr-0 my-0 h-dvh max-h-none w-full max-w-[620px] border-l pt-safe sm:rounded-l-dialog",
  /** A drawer that leaves the drawing beside it in view. */
  proof: "drawer-in ml-auto mr-0 my-0 h-dvh max-h-none w-full max-w-[600px] border-l pt-safe sm:rounded-l-dialog [--veil:rgb(16_18_30/0.14)]",
  nav: "drawer-in ml-0 mr-auto my-0 h-dvh max-h-none w-[304px] max-w-[88vw] border-r pt-safe [--from:-100%]",
  palette: "dialog-in mx-auto mt-[12dvh] mb-auto w-[calc(100%-32px)] max-w-[640px] rounded-dialog border max-h-[70dvh]",
};

interface ModalProps {
  title: string;
  onClose: () => void;
  shape?: keyof typeof SHAPES;
  /** For questions that need an answer: a click outside does nothing. */
  alert?: boolean;
  /** Read out by screen readers only. The content then shows its own heading. */
  hideTitle?: boolean;
  children: ReactNode;
}

/** The browser's own modal dialog, which traps focus, closes on Escape and hides the page behind it. */
export function Modal({ title, onClose, shape = "dialog", alert = false, hideTitle = false, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref} aria-labelledby={titleId} role={alert ? "alertdialog" : undefined}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onMouseDown={(event) => { if (!alert && event.target === ref.current) onClose(); }}
      className={`fixed overflow-hidden border-line bg-panel text-ink shadow-float ${SHAPES[shape]}`}
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        {hideTitle ? <h2 id={titleId} className="sr-only">{title}</h2> : (
          <header className="flex items-center justify-between gap-4 border-b border-line py-3 pl-6 pr-3">
            <h2 id={titleId} className="text-section">{title}</h2>
            <IconButton label="Close" onClick={onClose}><X className="size-4" /></IconButton>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}

export const ModalBody = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 ${className}`}>{children}</div>
);
export const ModalActions = ({ children }: { children: ReactNode }) => (
  <footer className="flex flex-col-reverse gap-2 border-t border-line px-6 pt-4 pb-safe sm:flex-row sm:justify-end sm:pb-4">{children}</footer>
);

interface AlertDialogProps {
  title: string;
  /** What will happen, and to whom. */
  children: ReactNode;
  /** The same verb as the button that opened this. */
  confirm: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}

/** Asks before something that cannot be taken back. Stays open to show an error. */
export function AlertDialog({ title, children, confirm, danger = true, onConfirm, onClose }: AlertDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={onClose} alert>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-3 text-muted">{children}<ErrorNote error={error} /></ModalBody>
        <ModalActions>
          <Button onClick={onClose} data-autofocus>Cancel</Button>
          <Button type="submit" look={danger ? "danger" : "primary"} busy={busy}>{confirm}</Button>
        </ModalActions>
      </form>
    </Modal>
  );
}
