import { ArrowLeft } from "lucide-react";
import { motion } from "motion/react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useOutletContext } from "react-router";
import { ApiError } from "../api/client";
import { BrandLogo } from "../brand/brand-logo";
import { LottieIndicator } from "../brand/lottie-indicator";
import { useCountdown } from "../lib/hooks";
import { useFlat } from "../lib/motion";
import { Aperture, type ApertureState, NOTCHES } from "../three/aperture";
import { GATE_MS } from "../three/fire";
import { SLIDE } from "../ui/bits";
import { ThemeToggle } from "../ui/theme-toggle";

type SetGate = (gate: { state: ApertureState; charge: number }) => void;

const CAPTION: Record<Exclude<ApertureState, "idle">, string> = {
  checking: "Checking with the server", verified: "Password verified", open: "Gate open",
  armed: "Verification gate armed — check your inbox", denied: "Not accepted", locked: "Locked after too many attempts",
};
const PROOFS = ["SHA-256 Verified", "RLS Isolated", "HMAC Anchored"];

/** The gate on its dark stage, beside a light form. It reacts to typing and to what the server answers. */
export function AuthLayout() {
  const [gate, setGate] = useState<{ state: ApertureState; charge: number }>({ state: "idle", charge: 0 });
  const { state } = gate;
  const { pathname } = useLocation();
  const { still } = useFlat();
  // On a phone the button is below the gate, which would then fire out of sight.
  useEffect(() => { if (state === "open" && !still) window.scrollTo({ top: 0, behavior: "smooth" }); }, [state, still]);
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-[52fr_48fr] lg:grid-rows-1">
      <div className="px-3 pt-[max(12px,env(safe-area-inset-top))] lg:sticky lg:top-0 lg:h-dvh lg:p-4">
        <aside data-theme="dark" className="vault flex h-[clamp(220px,34dvh,320px)] flex-col overflow-hidden rounded-[24px] border border-white/10 lg:h-full">
          <div className="spotlight" aria-hidden />
          <Aperture {...gate} warm={pathname === "/register"} room={0.22} className="absolute! inset-0 lg:bottom-16!" />
          <Link to="/" aria-label="Heimdall, back to the start page" className="absolute top-3 left-4 z-10 flex min-h-11 items-center text-ink lg:top-6 lg:left-7"><span className="sm:hidden"><BrandLogo size={30} /></span><span className="max-sm:hidden"><BrandLogo size={28} withName /></span></Link>
          <div className="absolute inset-x-0 bottom-4 z-10 flex flex-col items-center gap-4 px-4 lg:bottom-7">
            <p role="status" className="min-h-9">
              {state !== "idle" && <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#1a1c2b]/85 px-4 py-1.5 text-center text-caption text-ink"><LottieIndicator state={state} size={18} />{CAPTION[state]}</span>}
            </p>
            <ul className="hidden flex-wrap justify-center gap-2 lg:flex" aria-label="How the data is protected">
              {PROOFS.map((proof) => <li key={proof} className="rounded-full border border-white/12 bg-white/6 px-3.5 py-1.5 text-caption text-ink backdrop-blur-md">{proof}</li>)}
            </ul>
          </div>
        </aside>
      </div>
      <main className="flex flex-col px-safe pb-safe">
        <div className="flex items-center justify-between py-3">
          <Link to="/" className="inline-flex min-h-11 items-center gap-2 text-cell font-medium text-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden />Back to start page</Link>
          <ThemeToggle />
        </div>
        <div className="flex flex-1 items-start justify-center py-4 lg:items-center">
          <div className="panel w-full max-w-[480px] rounded-dialog! p-6 sm:p-9"><Outlet context={setGate satisfies SetGate} /></div>
        </div>
      </main>
      {/* The gate opens after 0.85 s, and its light carries the person into the dashboard. */}
      {state === "open" && !still && <div className="portal max-lg:[--from-y:18%] lg:[--from-x:26%]" style={{ animationDelay: `${GATE_MS - 400}ms` }} data-live aria-hidden />}
    </div>
  );
}

/** Two pages, one card. The marker slides, and the gate beside it changes its colors. */
export function AuthTabs() {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Sign in or create an account" className="mb-8 grid grid-cols-2 rounded-full border border-line bg-hover p-1">
      {[["/login", "Sign In"], ["/register", "Create Account"]].map(([to, label]) => (
        <Link key={to} to={to!} replace aria-current={pathname === to ? "page" : undefined}
          className={`relative isolate flex min-h-11 items-center justify-center rounded-full text-cell font-semibold transition-colors duration-150 ${pathname === to ? "text-ink" : "text-muted hover:text-ink"}`}>
          {pathname === to && <motion.span layoutId="auth-tab" transition={SLIDE} className="absolute inset-0 -z-10 rounded-full border border-line-strong bg-panel" />}{label}
        </Link>
      ))}
    </nav>
  );
}

export const useGate = () => useOutletContext<SetGate>();

/** How long to let the gate open before moving on. Nothing to wait for when nothing moves. */
export function useGateTime() {
  return useFlat().still ? 0 : GATE_MS;
}

const DENIED_MS = 1600;

interface SubmitOptions {
  /** What a lockout belongs to, such as the email. */
  lockKey?: string;
  /** The password being typed. The gate charges with its length, and never sees more than that. */
  password?: string;
  /** The request lets the person in, so the gate fires and opens. `then` runs once it has. */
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
      if (then) {
        await then();
        setOutcome(null);
      }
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
  <div className="space-y-7">
    <div className="space-y-2.5"><h1 className="text-title">{title}</h1>{intro && <p className="text-muted">{intro}</p>}</div>
    {children}
    {footer && <div className="border-t border-line pt-4 text-cell text-muted">{footer}</div>}
  </div>
);

export const TextLink = ({ to, state, children }: { to: string; state?: unknown; children: ReactNode }) => (
  <Link to={to} state={state} className="inline-flex min-h-11 items-center font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-gold md:pointer-fine:min-h-0">{children}</Link>
);
