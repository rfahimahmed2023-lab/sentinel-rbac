import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, Outlet, useOutletContext } from "react-router";
import { ApiError } from "../api/client";
import { BrandLogo } from "../brand/brand-logo";
import { LottieIndicator } from "../brand/lottie-indicator";
import { useCountdown } from "../lib/hooks";
import { useFlat } from "../lib/motion";
import { Aperture, type ApertureState, GATE_MS, NOTCHES } from "../three/aperture";

type SetGate = (gate: { state: ApertureState; charge: number }) => void;

const CAPTION: Record<ApertureState, string> = {
  idle: "Waiting for you", checking: "Checking your password", verified: "Password verified", open: "Gate open",
  armed: "Verification gate armed — check your inbox", denied: "Not accepted", locked: "Locked after too many attempts",
};

/** The gate beside the forms reacts to typing and to what the server answers. */
export function AuthLayout() {
  const [gate, setGate] = useState<{ state: ApertureState; charge: number }>({ state: "idle", charge: 0 });
  const { state } = gate;
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1">
      <aside className="relative flex h-[clamp(164px,28dvh,260px)] flex-col overflow-hidden border-b border-line pt-safe lg:h-dvh lg:border-r lg:border-b-0">
        <div className="absolute top-0 left-0 z-10 p-4 pt-[max(16px,env(safe-area-inset-top))] lg:p-8"><span className="sm:hidden"><BrandLogo size={26} /></span><span className="max-sm:hidden"><BrandLogo size={26} withName /></span></div>
        <Aperture {...gate} className="min-h-0 flex-1" />
        <p role="status" className={`absolute right-4 bottom-3 flex max-w-[34%] items-center justify-end gap-2 text-right text-caption lg:right-auto lg:bottom-8 lg:left-8 lg:max-w-none lg:text-left ${state === "armed" ? "text-gold" : "text-muted"}`}>
          {state !== "idle" && <LottieIndicator state={state} size={16} />}{CAPTION[state]}
        </p>
      </aside>
      {/* On success the form steps back, so the opening gate leads into the dashboard. */}
      <main className={`flex items-start justify-center px-safe py-8 pb-safe transition-opacity delay-300 duration-300 lg:items-center ${state === "open" ? "opacity-0" : ""}`}>
        <div className="w-full max-w-[400px]"><Outlet context={setGate satisfies SetGate} /></div>
      </main>
    </div>
  );
}

export const useGate = () => useOutletContext<SetGate>();

/** How long to let the gate open before moving on. Nothing to wait for when nothing moves. */
export function useGateTime() {
  const { flat, still } = useFlat();
  return still ? 0 : flat ? GATE_MS * 0.75 : GATE_MS;
}

const DENIED_MS = 1600;

interface SubmitOptions {
  /** What a lockout belongs to, such as the email. */
  lockKey?: string;
  /** The password being typed. The gate charges with its length, and never sees more than that. */
  password?: string;
  /** The request signs the person in, so the gate opens. `then` runs once it has. */
  opens?: boolean;
  then?: () => unknown;
  /** Something is on its way by email. */
  armed?: boolean;
}

/** Runs a form's request, follows a lockout the server announces, and plays both on the gate. */
export function useAuthSubmit(work: () => Promise<unknown>, { lockKey = "", password = "", opens = false, then, armed = false }: SubmitOptions = {}) {
  const setGate = useGate();
  const gateTime = useGateTime();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<"open" | "denied" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [lock, setLock] = useState<{ key: string; until: number } | null>(null);
  const lockedFor = useCountdown(lock?.key === lockKey ? lock.until : null);

  const state: ApertureState = outcome === "open" ? "open" : busy ? "checking" : lockedFor > 0 ? "locked" : outcome === "denied" ? "denied" : armed ? "armed" : "idle";
  const charge = armed ? 0 : Math.min(NOTCHES, [...password].length);
  useEffect(() => { setGate({ state, charge }); }, [state, charge, setGate]);
  useEffect(() => () => setGate({ state: "idle", charge: 0 }), [setGate]);
  useEffect(() => {
    if (outcome !== "denied") return;
    const timer = setTimeout(() => setOutcome(null), DENIED_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || lockedFor > 0) return;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      await work();
      if (opens) {
        setOutcome("open");
        await new Promise((resolve) => setTimeout(resolve, gateTime));
      }
      await then?.();
    } catch (caught) {
      const refusal = caught instanceof ApiError ? caught : null;
      if (refusal?.retryAfterSeconds) setLock({ key: lockKey, until: Date.now() + refusal.retryAfterSeconds * 1000 });
      else setError(caught);
      // The connection or the server failing is not a "no".
      if (refusal && refusal.status >= 400 && refusal.status < 500) setOutcome("denied");
    }
    setBusy(false);
  }
  return { onSubmit, busy, error, lockedFor, code: error instanceof ApiError ? error.code : null };
}

export const AuthCard = ({ title, intro, children, footer }: { title: string; intro?: ReactNode; children?: ReactNode; footer?: ReactNode }) => (
  <div className="space-y-6">
    <div className="space-y-1.5"><h1 className="text-title">{title}</h1>{intro && <p className="text-muted">{intro}</p>}</div>
    {children}
    {footer && <div className="border-t border-line pt-4 text-cell text-muted">{footer}</div>}
  </div>
);

export const TextLink = ({ to, state, children }: { to: string; state?: unknown; children: ReactNode }) => (
  <Link to={to} state={state} className="inline-flex min-h-11 items-center font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-gold md:pointer-fine:min-h-0">{children}</Link>
);
