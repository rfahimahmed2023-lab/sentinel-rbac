import { createContext, type FormEvent, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError, StepUpCancelled } from "../api/client";
import { useApi, useMe } from "../api/context";
import { demoAccounts, demoPassword } from "../lib/demo";
import { formatClock } from "../lib/format";
import { useCountdown } from "../lib/hooks";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field } from "../ui/field";
import { errorText } from "../ui/states";

interface Waiting { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void }

const StepUpContext = createContext<() => Promise<void>>(() => Promise.reject(new StepUpCancelled()));
/** Opens the password prompt without an action behind it. Resolves once the password is confirmed. */
export const useStepUp = () => useContext(StepUpContext);

/** Opens the password prompt whenever an action needs one, then lets the action carry on. */
export function StepUpProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const waiting = useRef<Waiting | null>(null);

  const ask = useCallback(() => {
    // Several requests at once share one prompt.
    if (!waiting.current) {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      waiting.current = { promise, resolve, reject };
      setOpen(true);
    }
    return waiting.current.promise;
  }, []);

  useEffect(() => {
    api.onPasswordNeeded(ask);
    return () => {
      api.onPasswordNeeded(null);
      waiting.current?.reject(new StepUpCancelled());
      waiting.current = null;
    };
  }, [api, ask]);

  function finish(settle: (waiting: Waiting) => void) {
    if (waiting.current) settle(waiting.current);
    waiting.current = null;
    setOpen(false);
  }
  return (
    <StepUpContext value={ask}>
      {children}
      {open && <StepUpDialog onDone={() => finish((w) => w.resolve())} onCancel={() => finish((w) => w.reject(new StepUpCancelled()))} />}
    </StepUpContext>
  );
}

function StepUpDialog({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const api = useApi();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const locked = useCountdown(lockedUntil);
  const email = useMe().data?.user.email;
  const demo = demoAccounts().some((account) => account.email === email) && demoPassword();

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
          <p className="text-muted">Sensitive actions need a fresh password check. One check covers you for 5 minutes.</p>
          {demo && <p className="rounded-control border border-line bg-hover px-4 py-2.5 text-cell text-muted">Every demo account has the same public password: <span className="data text-ink">{demo}</span></p>}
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
