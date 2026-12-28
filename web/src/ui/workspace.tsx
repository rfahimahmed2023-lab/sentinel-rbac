/** Small parts that the pages of the v2 workspace share. */
import { Eye, Hourglass } from "lucide-react";
import type { ReactNode } from "react";
import { useSession } from "../api/context";
import type { Department, WorkspaceTier } from "../api/types";
import { formatSpan } from "../lib/format";
import { useCountdown } from "../lib/hooks";
import { DEPARTMENT, TIER } from "../lib/standing";
import { Badge } from "./bits";
import { Button } from "./button";

const LOOK_ONLY = "View only: many people share this demo account";

/** A button that changes something. On a public demo account it is there to be seen, and says why it does nothing. */
export function ChangeButton({ disabled, title, ...rest }: Parameters<typeof Button>[0]) {
  const { demo } = useSession();
  return <Button disabled={demo || disabled} title={demo ? LOOK_ONLY : title} {...rest} />;
}

/** Once at the top of a page whose changes are switched off. */
export function ViewOnlyNote() {
  const { demo } = useSession();
  return demo && (
    <p className="flex items-start gap-2.5 rounded-card border border-line bg-panel px-5 py-3 text-cell text-muted" role="note">
      <Eye className="mt-0.5 size-[18px] shrink-0 text-gold" aria-hidden /><span><strong className="font-semibold text-ink">View only.</strong> Many people share this demo account, so you can open everything here and change nothing. In your own workspace these buttons work.</span>
    </p>
  );
}

export const Placement = ({ department, tier }: { department: Department; tier: WorkspaceTier }) => <>{DEPARTMENT[department]}, {TIER[tier]}</>;

/** How long a grant is still open. */
export function TimeLeft({ until, onEnd }: { until: string; onEnd?: () => void }) {
  const left = useCountdown(Date.parse(until));
  if (left === 0) return <EndedBadge {...(onEnd && { onEnd })} />;
  return <span role="timer" aria-label="Time left" className="inline-flex items-center gap-1.5 rounded-full border border-verified/40 px-2.5 py-0.5 text-verified"><Hourglass className="size-3.5" aria-hidden /><span className="data">{formatSpan(left)}</span></span>;
}
/** `ref` runs once, when this takes the place of the timer. */
const EndedBadge = ({ onEnd }: { onEnd?: () => void }) => <span ref={(node) => { if (node) onEnd?.(); }}><Badge>Ran out</Badge></span>;

/** A list with a heading. Says something useful when it is empty. */
export const Block = ({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-section">{title}</h2>{actions}</div>
    {children}
  </section>
);
