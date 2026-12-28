import { ChevronDown, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { useApi } from "../api/context";
import { demoPeople, openDemo } from "../lib/demo";
import { cue } from "../lib/sound";

/** Who the demo can be seen as, below the sign-in form. One click signs in for real. */
export function PersonaGuide({ disabled, submit }: { disabled: boolean; submit: (job: () => Promise<unknown>) => Promise<void> }) {
  const api = useApi();
  const people = demoPeople();
  const [picked, setPicked] = useState<string | null>(null);
  // The seeded company has more than the four roles. Other demo servers have the button above.
  if (people.length <= 4) return null;
  return (
    <details className="group rounded-card border border-line">
      <summary className="flex min-h-[52px] list-none items-center justify-between gap-3 rounded-card px-5 text-cell font-semibold hover:bg-hover [&::-webkit-details-marker]:hidden">
        Choose who to look around as<ChevronDown className="size-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-180" aria-hidden />
      </summary>
      <ul aria-label="Demo people" className="max-h-[272px] divide-y divide-line overflow-y-auto overscroll-contain border-t border-line">
        {people.map(({ email, title, about }) => (
          <li key={email}>
            <button type="button" disabled={disabled} className="press flex min-h-[60px] w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-hover disabled:cursor-progress disabled:opacity-60"
              onClick={() => { cue("tick"); setPicked(email); void submit(() => openDemo(api, email)).finally(() => setPicked(null)); }}>
              <span className="min-w-0 flex-1"><span className="block text-cell font-semibold">{title}</span><span className="block text-caption text-muted">{about}</span></span>
              {picked === email && <LoaderCircle className="size-4 shrink-0 animate-spin text-gold" aria-hidden />}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
