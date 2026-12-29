import { Banknote, FileWarning, KeyRound, LoaderCircle, type LucideIcon, RotateCcw, ShieldCheck, ShieldX, UserRoundX } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useApi } from "../api/context";
import type { BreachScenario, BreachVerdict, ChainDiff, PolicySeverity } from "../api/types";
import { formatMicros, visible } from "../lib/format";
import { cue } from "../lib/sound";
import { Accent, Badge } from "../ui/bits";
import { Button } from "../ui/button";
import { ErrorNote } from "../ui/states";

const ATTACKS: { id: BreachScenario; icon: LucideIcon; title: string; plan: string; why: string }[] = [
  { id: "offboard_jwt_replay", icon: UserRoundX, title: "Replay Offboarded JWT", plan: "HR let this person go a moment ago. Their token is still signed and has minutes left.",
    why: "The signature was fine and the clock had not run out. But offboarding raises the version of the membership, and every request compares it with the one in the token." },
  { id: "hr_read_finance", icon: Banknote, title: "Read Finance Ledger as HR", plan: "An HR Department Admin asks for the records of another department.",
    why: "Being an admin of one department says nothing about the next. Finance has to grant the access first, and row security in the database would have shown no rows either." },
  { id: "jit_self_approve", icon: KeyRound, title: "Self-Approve 48h JIT Access", plan: "Someone asks for temporary access, and then says yes to it themselves.",
    why: "Whoever asks is never the one who decides, whatever their rank. The database holds the same rule, in case somebody gets around the code." },
  { id: "audit_row_tamper", icon: FileWarning, title: "Tamper Audit Row #41", plan: "An intruder with database access rewrites who was made an Admin in event 41, right before event 42.",
    why: "The changed row no longer gives the hash that was recorded for it, and the event after it still names the original. Hiding one change would mean rewriting every event since." },
];
export const SEVERITY: Record<PolicySeverity, "neutral" | "gold" | "threat"> = { info: "neutral", warning: "gold", high: "threat", critical: "threat" };

/** Four attacks on the running server, for anyone. Its real policy engine answers, and nothing is written anywhere. */
export function BreachSandbox() {
  const api = useApi();
  const [running, setRunning] = useState<BreachScenario | null>(null);
  const [verdict, setVerdict] = useState<BreachVerdict | null>(null);
  const [restored, setRestored] = useState<ChainDiff | null>(null);
  const [error, setError] = useState<unknown>(null);
  const tampered = verdict?.chainDiff !== undefined;

  // The light of the whole page turns crimson while a row stands changed.
  useEffect(() => {
    if (!tampered) return;
    document.documentElement.dataset.mood = "alert";
    return () => { delete document.documentElement.dataset.mood; };
  }, [tampered]);

  async function run(scenario: BreachScenario) {
    setRunning(scenario);
    setError(null);
    try {
      const answer = await api.breach(scenario);
      setRestored(null);
      setVerdict(answer);
      cue("deny");
    } catch (caught) { setError(caught); }
    setRunning(null);
  }
  function restore(diff: ChainDiff) {
    setVerdict(null);
    setRestored(diff);
    cue("verify");
  }

  return (
    <section id="breach" aria-labelledby="breach-title" className="mx-auto max-w-[1360px] scroll-mt-24 px-safe py-16 md:py-24">
      <h2 id="breach-title" className="text-[clamp(32px,4vw,52px)] leading-[1.08] tracking-[-0.03em]">Try to breach <Accent>Heimdall.</Accent></h2>
      <p className="mt-4 max-w-[58ch] text-[18px] leading-[1.6] font-medium text-muted">Pick an attack. It goes to the running server, whose own policy engine answers. You need no account, and nothing is written.</p>
      <div className="mt-10 grid gap-4 lg:grid-cols-[5fr_6fr] lg:gap-6">
        <div role="group" aria-label="Attacks" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
          {ATTACKS.map(({ id, icon: Icon, title, plan }) => {
            const active = verdict?.scenario === id;
            return (
              <button key={id} type="button" disabled={running !== null} aria-pressed={active} aria-busy={running === id || undefined} onClick={() => void run(id)}
                className={`spot press flex min-h-[104px] items-start gap-4 rounded-card border bg-panel p-5 text-left shadow-[var(--panel-shadow)] disabled:cursor-progress ${active ? "border-threat/60" : "border-line hover:bg-hover"}`}>
                <span className={`flex size-11 shrink-0 items-center justify-center rounded-control border ${active ? "border-threat/50 bg-threat/10 text-threat" : "border-[#242b4d] bg-[#14192e] text-[#e5b45c]"}`}>
                  {running === id ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : <Icon className="size-5" aria-hidden />}
                </span>
                <span className="min-w-0"><span className="block font-semibold">{title}</span><span className="mt-0.5 block text-cell text-muted">{plan}</span></span>
              </button>
            );
          })}
        </div>
        <div data-theme="dark" aria-live="polite" data-testid="verdict" className={`vault flex min-h-[420px] flex-col justify-center overflow-hidden rounded-[28px] border p-6 transition-[border-color] duration-500 sm:p-9 ${tampered ? "border-threat" : "border-transparent"}`}>
          {error !== null && <ErrorNote error={error} className="mb-6" />}
          {verdict ? <Verdict key={verdict.scenario} verdict={verdict} onRestore={restore} /> : restored ? <Restored diff={restored} /> : <Waiting />}
        </div>
      </div>
    </section>
  );
}

const Waiting = () => (
  <div className="max-w-[46ch] space-y-3">
    <ShieldCheck className="size-9 text-gold" aria-hidden />
    <h3 className="text-section">The gate is watching</h3>
    <p className="text-muted">The answer appears here: the rule that stopped you, how serious it is, and how many microseconds the decision took.</p>
  </div>
);

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0"><dt className="text-caption text-muted">{label}</dt><dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{children}</dd></div>
);

function Verdict({ verdict, onRestore }: { verdict: BreachVerdict; onRestore: (diff: ChainDiff) => void }) {
  const { scenario, decision, ruleId, severity, latencyUs, reason, httpStatus, chainDiff } = verdict;
  const attack = ATTACKS.find(({ id }) => id === scenario)!;
  return (
    <div className="dialog-in space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="flex items-center gap-3 font-display text-[clamp(44px,6vw,72px)] leading-none font-bold tracking-[-0.03em] text-threat"><ShieldX className="size-[0.8em]" aria-hidden />{decision}</p>
        <Badge tone={SEVERITY[severity]}><span className="capitalize">{severity}</span></Badge>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-[1fr_1fr_2fr]">
        <Fact label="HTTP status">{httpStatus}</Fact>
        <Fact label="Decided in"><span className="tabular-nums">{formatMicros(latencyUs)}</span></Fact>
        <div className="max-sm:col-span-2"><Fact label="Rule"><span className="data">{visible(ruleId)}</span></Fact></div>
      </dl>
      <div className="space-y-2">
        <p className="max-w-[62ch]">{attack.why}</p>
        {!chainDiff && <p className="max-w-[62ch] text-cell text-muted">In the engine’s words: {visible(reason)}</p>}
      </div>
      {chainDiff && <Diff diff={chainDiff} onRestore={() => onRestore(chainDiff)} />}
    </div>
  );
}

function Diff({ diff, onRestore }: { diff: ChainDiff; onRestore: () => void }) {
  return (
    <div className="space-y-4 border-t border-line pt-5">
      <p className="text-cell">Event {diff.sequence}, <span className="data">{visible(diff.tamperedField)}</span>: <s className="text-muted">{visible(diff.originalValue)}</s> became <strong className="text-threat">{visible(diff.tamperedValue)}</strong></p>
      <dl className="space-y-3">
        <Hash label={`Recorded for event ${diff.sequence}, and named by event ${diff.sequence + 1}`} value={diff.expectedHash} tone="text-verified" />
        <Hash label="What the changed row gives now" value={diff.actualHash} tone="text-threat" />
      </dl>
      <Button look="primary" onClick={onRestore}><RotateCcw className="size-4" aria-hidden />Verify & Restore</Button>
    </div>
  );
}
const Hash = ({ label, value, tone }: { label: string; value: string; tone: string }) => (
  <div><dt className="text-caption text-muted">{label}</dt><dd className={`data mt-1 [overflow-wrap:anywhere] ${tone}`}>{value}</dd></div>
);

const Restored = ({ diff }: { diff: ChainDiff }) => (
  <div className="dialog-in max-w-[56ch] space-y-4">
    <ShieldCheck className="size-9 text-verified" aria-hidden />
    <h3 className="text-section">The row is back, and the chain adds up</h3>
    <p className="text-muted">With <span className="data text-ink">{visible(diff.tamperedField)}</span> set to {visible(diff.originalValue)} again, event {diff.sequence} gives the hash that event {diff.sequence + 1} has named all along.</p>
    <dl><Hash label={`Event ${diff.sequence}`} value={diff.expectedHash} tone="text-verified" /></dl>
  </div>
);
