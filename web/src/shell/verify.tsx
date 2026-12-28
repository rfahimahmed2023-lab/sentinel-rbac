import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { type CheckResult, useLastCheck, useSession, useVerifyChain } from "../api/context";
import type { AuditEvent, Verification } from "../api/types";
import { cue } from "../lib/sound";
import type { Tone } from "../ui/bits";
import type { BlockState } from "../three/chain";

interface Verify {
  run: () => void;
  /** Checks unless one ran here in the last few minutes. For pages that show a live result on arrival. */
  arrive: () => void;
  pending: boolean;
  error: unknown;
  /** The newest check, from this visit or from the log. */
  check: CheckResult | null | undefined;
  /** How long the last check run here took, there and back. */
  ms: number | null;
  /** Names the last check run here, so a drawing can play it. */
  id: string | null;
}
const VerifyContext = createContext<Verify | null>(null);

/** One chain check shared by the palette, the top bar, the overview and the audit page. */
export function VerifyProvider({ children }: { children: ReactNode }) {
  const { organizationId } = useSession();
  return <CompanyVerify key={organizationId}>{children}</CompanyVerify>;
}

function CompanyVerify({ children }: { children: ReactNode }) {
  const verify = useVerifyChain();
  const check = useLastCheck().data;
  const [last, setLast] = useState<CheckResult | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<{ error: unknown; byItself: boolean } | null>(null);
  const busy = useRef(false);
  const startedAt = useRef(0);

  const start = useCallback(async (byItself: boolean) => {
    if (busy.current) return;
    busy.current = true;
    startedAt.current = Date.now();
    setPending(true);
    setFailed(null);
    await verify().then((check) => {
      setLast(check);
      // A check that the page runs by itself speaks up only for bad news.
      if (!check.result.valid) cue("deny"); else if (!byItself) cue("verify");
    }, (error: unknown) => setFailed({ error, byItself }));
    busy.current = false;
    setPending(false);
  }, [verify]);
  const run = useCallback(() => void start(false), [start]);
  // Every check is written to the log and a person may run 20 in 10 minutes, so walking between pages must not use them up.
  const arrive = useCallback(() => { if (Date.now() - startedAt.current > ARRIVAL_EVERY) void start(true); }, [start]);

  // Nobody asked for the check on arrival. If the limit stops it, the last logged result is the better answer.
  const quiet = check && failed?.byItself && failed.error instanceof ApiError && failed.error.status === 429;
  return <VerifyContext value={{ run, arrive, pending, error: quiet ? null : failed?.error, check, ms: last?.ms ?? null, id: last?.checkedAt ?? null }}>{children}</VerifyContext>;
}
const ARRIVAL_EVERY = 5 * 60_000;

/** Runs a check when a page opens. */
export function useVerifyOnArrival(allowed: boolean) {
  const { arrive } = useVerify();
  useEffect(() => { if (allowed) arrive(); }, [allowed, arrive]);
}

export function useVerify(): Verify {
  const verify = useContext(VerifyContext);
  if (!verify) throw new Error("VerifyProvider is missing");
  return verify;
}

const REASON = {
  content_changed: "was edited after it was written",
  event_missing: "is missing",
  unexpected_event: "was never recorded by the chain",
} as const;

/** What a check means, in one short and one full version. */
export function explain(result: Verification): { tone: Tone; title: string; detail: string } {
  const { anchor } = result;
  if (!result.valid) {
    const at = result.brokenAtSequence;
    if (result.reason === "anchor_untrusted") {
      return { tone: "threat", title: "Anchor damaged", detail: "The external copy of the chain was tampered with, so it cannot confirm this log." };
    }
    return {
      tone: "threat", title: "Tampering found",
      detail: result.reason === "anchor_mismatch"
        ? `The log was rewritten. It no longer matches the external anchor at event ${at}, so the change is there or earlier.`
        : `Event ${at} ${REASON[result.reason]}. Do not rely on it or on anything after it.`,
    };
  }
  const checked = `All ${result.verifiedCount.toLocaleString("en")} events link up`;
  if (anchor.status === "matched") {
    return { tone: "verified", title: "Chain verified", detail: `${checked}, and events up to ${anchor.sequence.toLocaleString("en")} match the external anchor.` };
  }
  return {
    tone: "gold", title: "Verified, not anchored",
    detail: `${checked}, but ${anchor.status === "none" ? "there is no external anchor yet" : "the external anchor cannot be reached"}. A rewrite of the whole database would not show.`,
  };
}

/** How one event looks after a check. */
export function blockState(event: AuditEvent, result: Verification | undefined): BlockState {
  if (!result) return "plain";
  if (result.valid) return event.sequence <= result.verifiedCount ? "verified" : "plain";
  const at = result.brokenAtSequence;
  if (at === null) return "suspect";
  if (event.sequence === at) return "broken";
  return event.sequence < at && result.reason !== "anchor_mismatch" ? "verified" : "suspect";
}
