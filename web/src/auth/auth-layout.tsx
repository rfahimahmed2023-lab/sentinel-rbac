import { ArrowLeft, CloudOff } from "lucide-react";
import { motion } from "motion/react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useOutletContext } from "react-router";
import { ApiError } from "../api/client";
import { useApi, useSession } from "../api/context";
import { BrandLogo } from "../brand/brand-logo";
import { LottieIndicator } from "../brand/lottie-indicator";
import { useCountdown } from "../lib/hooks";
import { useFlat } from "../lib/motion";
import { cue } from "../lib/sound";
import { Aperture, type ApertureState, NOTCHES } from "../three/aperture";
import { GATE_MS } from "../three/fire";
import { Accent, SLIDE } from "../ui/bits";
import { Button } from "../ui/button";
import { SoundToggle } from "../ui/sound-toggle";
import { ThemeToggle } from "../ui/theme-toggle";

type SetGate = (gate: { state: ApertureState; charge: number }) => void;

const CAPTION: Record<Exclude<ApertureState, "idle">, string> = {
  checking: "Checking with the server", verified: "Password verified", open: "Gate open",
  armed: "Verification gate armed — check your inbox", denied: "Not accepted", locked: "Locked after too many attempts",
};
const PROOFS = ["SHA-256 Verified", "RLS Isolated", "HMAC Anchored"];

/** Unified atmospheric gateway: the Bifrost and the form share one seamlessly blended canvas on desktop and mobile. */
export function AuthLayout() {
  const [gate, setGate] = useState<{ state: ApertureState; charge: number }>({ state: "idle", charge: 0 });
  const { state } = gate;
  const { pathname } = useLocation();
  const { still } = useFlat();
  const { status } = useSession();
  // On a phone the button is below the gate, which would then fire out of sight.
  useEffect(() => { if (state === "open" && !still) window.scrollTo({ top: 0, behavior: "smooth" }); }, [state, still]);
  useEffect(() => { if (state === "open") cue("lock"); else if (state === "denied" || state === "locked") cue("deny"); }, [state]);
  return (
    <div className="auth-canvas flex min-h-dvh flex-col">
      <header data-theme="dark" className="relative z-20 flex items-center justify-between gap-3 px-safe pt-[max(12px,env(safe-area-inset-top))] pb-2 text-ink lg:px-10 lg:pt-6">
        <Link to="/" aria-label="Heimdall, back to the start page" className="flex min-h-11 items-center text-ink"><BrandLogo size={30} withName /></Link>
        <div className="flex items-center gap-1">
          <Link to="/#architecture" className={QUIET}>Documentation</Link>
          <SoundToggle className="rounded-full! text-ink!" />
          <ThemeToggle className="rounded-full! text-ink!" />
        </div>
      </header>
      <div className="mx-auto grid w-full max-w-[1440px] flex-1 grid-rows-[auto_1fr] lg:grid-cols-[1.05fr_1fr] lg:grid-rows-1 lg:items-center">
        <aside data-theme="dark" className="relative isolate flex h-[clamp(210px,28dvh,275px)] flex-col items-center justify-center overflow-visible text-ink lg:sticky lg:top-16 lg:h-[calc(100dvh-5.5rem)] lg:self-start">
          <div aria-hidden className="gate-aura pointer-events-none absolute inset-0 m-auto size-[min(78vw,320px)] rounded-full lg:size-[min(42vw,560px)]" />
          <Aperture {...gate} warm={pathname === "/register"} room={0.28} className="absolute! inset-0 max-lg:bottom-6! lg:bottom-16!" />
          <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col items-center gap-3 px-4 lg:bottom-8">
            <p role="status" className="min-h-9">
              {state !== "idle" && <span className="liquid-glass liquid-solid inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-center text-caption font-medium text-ink"><LottieIndicator state={state} size={18} />{CAPTION[state]}</span>}
            </p>
            <ul className="hidden flex-wrap justify-center gap-2 lg:flex" aria-label="How the data is protected">
              {PROOFS.map((proof) => <li key={proof} className="liquid-glass flex items-center gap-2 rounded-full px-4 py-1.5 text-caption font-medium text-muted"><span aria-hidden className="size-1.5 rounded-full bg-champagne" />{proof}</li>)}
            </ul>
          </div>
        </aside>
        <main className="flex min-w-0 flex-col items-center justify-start gap-5 px-safe pt-2 pb-safe lg:justify-center lg:py-8">
          {status === "unreachable" && <Offline />}
          <div className="panel w-full max-w-[500px] rounded-[24px]! p-6 shadow-[0_1px_2px_rgb(10_12_28/0.24),0_28px_70px_rgb(5_8_22/0.45)]! sm:p-10">
            {ENTRANCES.some(({ to }) => to === pathname) && <Tabs />}
            <Outlet context={setGate satisfies SetGate} />
          </div>
          <div data-theme="dark"><Link to="/" className={QUIET}><ArrowLeft className="mr-2 size-4" aria-hidden />Back to overview</Link></div>
        </main>
      </div>
      {/* The gate opens after 0.85 s, and its light carries the person into the dashboard. */}
      {state === "open" && !still && <div className="portal max-lg:[--from-y:16%] lg:[--from-x:25%]" style={{ animationDelay: `${GATE_MS - 400}ms` }} data-live aria-hidden />}
    </div>
  );
}

const ENTRANCES = [{ to: "/login", label: "Sign In" }, { to: "/register", label: "Create Account" }];

/** Stays in place while the form below it changes, so the glass can slide from one side to the other. */
function Tabs() {
  const { pathname, state } = useLocation();
  return (
    <nav aria-label="Sign in or create an account" className="liquid-pill-track mb-8 grid grid-cols-2 rounded-full p-1">
      {ENTRANCES.map(({ to, label }) => (
        <Link key={to} to={to} replace state={state} aria-current={to === pathname ? "page" : undefined}
          className={`relative isolate flex min-h-[46px] items-center justify-center rounded-full px-3 text-cell font-semibold whitespace-nowrap transition-colors duration-150 ${to === pathname ? "text-ink" : "text-muted hover:text-ink"}`}>
          {to === pathname && <motion.span layoutId="entrance" transition={SLIDE} className="liquid-pill-thumb" />}
          {label}
        </Link>
      ))}
    </nav>
  );
}

const QUIET = "inline-flex min-h-11 items-center rounded-full px-3.5 text-cell font-medium text-muted transition-colors duration-150 hover:text-ink";

/** Above the form and not instead of it. */
function Offline() {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="flex w-full max-w-[500px] flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-threat/40 bg-panel px-5 py-3 text-cell">
      <span className="flex min-w-0 flex-1 basis-[240px] items-start gap-2.5"><CloudOff className="mt-0.5 size-[18px] shrink-0 text-threat" aria-hidden />The server cannot be reached. You can fill in the form, and send it once the server is back.</span>
      <Button busy={busy} onClick={() => { setBusy(true); void api.restore().finally(() => setBusy(false)); }}>Try again</Button>
    </div>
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
  const [outcome, setOutcome] = useState<"open" | "verified" | "denied" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [lock, setLock] = useState<{ key: string; until: number } | null>(null);
  const lockedFor = useCountdown(lock?.key === lockKey ? lock.until : null);

  const state: ApertureState = outcome === "open" ? "open" : outcome === "verified" ? "verified" : busy ? "checking" : lockedFor > 0 ? "locked" : outcome === "denied" ? "denied" : armed ? "armed" : "idle";
  const charge = armed ? 0 : Math.min(NOTCHES, [...password].length);
  useEffect(() => { setGate({ state, charge }); }, [state, charge, setGate]);
  useEffect(() => () => setGate({ state: "idle", charge: 0 }), [setGate]);
  useEffect(() => {
    if (outcome !== "denied") return;
    const timer = setTimeout(() => setOutcome(null), DENIED_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  async function submit(job = work) {
    if (busy || lockedFor > 0) return;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const result = await job();
      if (result === "verified") {
        setOutcome("verified");
      } else if (opens) {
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
  const onSubmit = (event: FormEvent) => { event.preventDefault(); void submit(); };
  return { onSubmit, submit, busy, error, lockedFor, code: error instanceof ApiError ? error.code : null, resetOutcome: () => setOutcome(null) };
}

export const AuthCard = ({ title, accent, intro, children, footer }: { title: string; /** The italic end of the headline. */ accent?: string; intro?: ReactNode; children?: ReactNode; footer?: ReactNode }) => (
  <div className="space-y-7">
    <div>
      <p className="data font-semibold! tracking-[0.04em] text-gold">HEIMDALL // ACCESS GATEWAY</p>
      <h1 className="mt-3 text-title">{title}{accent && <> <Accent>{accent}</Accent></>}</h1>
      {intro && <p className="mt-3 text-muted">{intro}</p>}
    </div>
    {children}
    {footer && <div className="border-t border-line pt-4 text-cell text-muted">{footer}</div>}
  </div>
);

export const TextLink = ({ to, state, children }: { to: string; state?: unknown; children: ReactNode }) => (
  <Link to={to} state={state} className="inline-flex min-h-11 items-center font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-gold md:pointer-fine:min-h-0">{children}</Link>
);
