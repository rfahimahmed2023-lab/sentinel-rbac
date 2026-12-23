import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Link, Outlet, useOutletContext } from "react-router";
import { ApiError } from "../api/client";
import { BrandLogo } from "../brand/brand-logo";
import { LottieIndicator } from "../brand/lottie-indicator";
import { useCountdown } from "../lib/hooks";
import { Aperture, type ApertureState } from "../three/aperture";

type SetAperture = (state: ApertureState) => void;

const CAPTION: Record<ApertureState, string> = {
  idle: "Waiting for you", checking: "Checking your password", verified: "Password verified", locked: "Locked after too many attempts",
};

/** The iris beside the forms reacts to what the server answers. */
export function AuthLayout() {
  const [aperture, setAperture] = useState<ApertureState>("idle");
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1">
      <aside className="relative flex h-[clamp(148px,26dvh,240px)] flex-col overflow-hidden border-b border-line pt-safe lg:h-dvh lg:border-r lg:border-b-0">
        <div className="absolute top-0 left-0 z-10 p-4 pt-[max(16px,env(safe-area-inset-top))] lg:p-8"><BrandLogo size={26} withName /></div>
        <Aperture state={aperture} className="min-h-0 flex-1" />
        <p className="absolute right-4 bottom-3 flex items-center gap-2 text-caption text-muted lg:right-auto lg:bottom-8 lg:left-8">
          {aperture !== "idle" && <LottieIndicator state={aperture} size={16} />}{CAPTION[aperture]}
        </p>
      </aside>
      <main className="flex items-start justify-center px-safe py-8 pb-safe lg:items-center">
        <div className="w-full max-w-[400px]"><Outlet context={setAperture satisfies SetAperture} /></div>
      </main>
    </div>
  );
}

export const useAperture = () => useOutletContext<SetAperture>();

/** Runs a form's request, and follows a lockout the server announces. `lockKey` is what the lockout belongs to, such as the email. */
export function useAuthSubmit(work: () => Promise<unknown>, lockKey = "") {
  const setAperture = useAperture();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [lock, setLock] = useState<{ key: string; until: number } | null>(null);
  const lockedFor = useCountdown(lock?.key === lockKey ? lock.until : null);

  useEffect(() => { setAperture(busy ? "checking" : lockedFor > 0 ? "locked" : "idle"); }, [busy, lockedFor > 0, setAperture]);
  useEffect(() => () => setAperture("idle"), [setAperture]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || lockedFor > 0) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      setAperture("verified");
    } catch (caught) {
      const wait = caught instanceof ApiError ? caught.retryAfterSeconds : null;
      if (wait) setLock({ key: lockKey, until: Date.now() + wait * 1000 });
      else setError(caught);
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
