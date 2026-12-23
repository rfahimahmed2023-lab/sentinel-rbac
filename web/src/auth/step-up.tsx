import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, StepUpCancelled } from "../api/client";
import { useApi } from "../api/context";
import { formatClock } from "../lib/format";
import { useCountdown } from "../lib/hooks";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field } from "../ui/field";
import { errorText } from "../ui/states";

interface Waiting { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void }

/** Opens the password prompt whenever an action needs one, then lets the action carry on. */
export function StepUpProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const waiting = useRef<Waiting | null>(null);

  useEffect(() => {
    api.onPasswordNeeded(() => {
      // Several requests at once share one prompt.
      if (!waiting.current) {
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        waiting.current = { promise, resolve, reject };
        setOpen(true);
      }
      return waiting.current.promise;
    });
    return () => {
      api.onPasswordNeeded(null);
      waiting.current?.reject(new StepUpCancelled());
      waiting.current = null;
    };
  }, [api]);

  function finish(settle: (waiting: Waiting) => void) {
    if (waiting.current) settle(waiting.current);
    waiting.current = null;
    setOpen(false);
  }
  return (
    <>
      {children}
      {open && <StepUpDialog onDone={() => finish((w) => w.resolve())} onCancel={() => finish((w) => w.reject(new StepUpCancelled()))} />}
    </>
  );
}

function StepUpDialog({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const api = useApi();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const locked = useCountdown(lockedUntil);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.confirmPassword(password);
      onDone();
    } catch (caught) {
      setBusy(false);
      setPassword("");
      setError(caught);
      if (caught instanceof ApiError && caught.retryAfterSeconds) setLockedUntil(Date.now() + caught.retryAfterSeconds * 1000);
    }
  }
  const problem = locked > 0 ? `Too many attempts. Try again in ${formatClock(locked)}.` : lockedUntil ? null : errorText(error);
  return (
    <Modal title="Confirm your password" onClose={onCancel} alert>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-4">
          <p className="text-muted">This action needs a fresh password check. It then covers you for 5 minutes.</p>
          <Field label="Password" type="password" autoComplete="current-password" required maxLength={128} data-autofocus
            value={password} onChange={(event) => { setPassword(event.target.value); if (!locked) setLockedUntil(null); }} error={problem} />
        </ModalBody>
        <ModalActions>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" look="primary" busy={busy} disabled={locked > 0}>Confirm</Button>
        </ModalActions>
      </form>
    </Modal>
  );
}
