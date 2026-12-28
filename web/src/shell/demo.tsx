import { ChevronDown, LoaderCircle, ShieldAlert, ShieldX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { useApi, useCompany, useMe, useMembers, usePermissions, useSession } from "../api/context";
import type { SystemRole } from "../api/types";
import { RoleInsignia } from "../brand/role-badge";
import { demoPassword, demoPeople } from "../lib/demo";
import { mainRole } from "../lib/permissions";
import { cue } from "../lib/sound";
import { Dot } from "../ui/bits";
import { Button } from "../ui/button";
import { Menu } from "../ui/menu";
import { ErrorNote } from "../ui/states";
import { Toast } from "../ui/toast";
import { UserAvatar } from "../ui/user-avatar";

const titleOf = (role: SystemRole) => role[0]!.toUpperCase() + role.slice(1);
/** An Owner, a Member, an HR Department Admin. */
const withArticle = (title: string) => (title === "Leadership" ? title : `${/^([aeio]|hr )/i.test(title) ? "an" : "a"} ${title}`);
const sentence = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** The people of the demo company, or null for everyone who is not signed in to one of them. */
export function useDemo() {
  const api = useApi();
  const me = useMe().data?.user;
  const members = useMembers().data?.members;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const accounts = demoPeople();
  if (!me || !accounts.some(({ email }) => email === me.email)) return null;
  const people = accounts.map(({ role: usual, email, title }) => {
    const member = members?.find((one) => one.email === email);
    const role = (member && mainRole(member)) ?? usual;
    // The role as the server has it now. Someone may have changed it while looking around as the Owner.
    return { email, name: member?.name ?? (email === me.email ? me.name : email), avatarUrl: member?.avatarUrl ?? null, role, title: title === titleOf(usual) ? titleOf(role) : title, current: email === me.email };
  });
  return {
    people, busy, error, current: people.find((person) => person.current)!,
    switchTo(email: string) {
      setBusy(true);
      setError(null);
      switched = true;
      // On success the whole frame is built again for the new person, so only a failure needs a hand here.
      api.switchAccount({ email, password: demoPassword()! }).catch((caught: unknown) => { switched = false; setError(caught); setBusy(false); });
    },
  };
}
export type Demo = NonNullable<ReturnType<typeof useDemo>>;

/** Set by a switch, so that the keyboard continues at the switcher of the new page. */
let switched = false;
export const isSwitch = () => switched;

/** Signs in as another of the demo accounts, with a real sign-in. */
export function RoleSwitcher({ demo, className = "" }: { demo: Demo; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const button = box.current!.querySelector("button")!;
    if (!switched || button.offsetParent === null) return;
    switched = false;
    button.focus({ preventScroll: true });
  }, []);
  const { current, people, busy } = demo;
  return (
    <div ref={box} className={className}>
      <Menu label={`Viewing as: ${current.title}`} align="fit"
        triggerClass="control liquid-glass flex items-center gap-2 rounded-full px-3.5 text-cell font-medium whitespace-nowrap text-muted transition-colors duration-150 hover:text-ink"
        trigger={<>
          {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <RoleInsignia role={current.role} size={16} />}
          <span><span className="md:max-xl:sr-only">Viewing as: </span><span className="font-semibold text-ink">{current.title}</span></span>
          <ChevronDown className="size-4 shrink-0" aria-hidden />
        </>}
        items={people.map(({ email, name, avatarUrl, title, current }) => ({
          key: email, current, onSelect: () => { if (!current && !busy) { cue("tick"); demo.switchTo(email); } },
          label: <><UserAvatar name={name} url={avatarUrl} size={34} /><span className="min-w-0 flex-1 py-1"><span className="block font-semibold">{title}</span><span className="block truncate text-caption text-muted">{name}</span></span>{current && <Dot tone="gold" />}</>,
        }))} />
    </div>
  );
}

/** Below the top bar. On a phone it holds the switcher, which has no room above. */
export function DemoBar({ demo }: { demo: Demo }) {
  const permissions = usePermissions();
  // The test must fail for real, so it is there only for the roles that lack the permission.
  const mayTest = permissions !== undefined && !permissions.has("members.invite");
  // Set by a public server only. On a developer's machine the demo accounts can do what their role allows.
  const { demo: guarded } = useSession();
  const { current, error } = demo;
  const who = withArticle(current.title);
  return (
    <div role="region" aria-label="Demo" className={`border-t border-line px-safe py-2 ${mayTest || guarded || error !== null ? "" : "md:hidden"}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <RoleSwitcher demo={demo} className="md:hidden" />
        {mayTest && <p className="hidden min-w-0 flex-1 text-cell text-muted md:block">{sentence(who)} may not invite people. Try it, and see the refusal arrive in the audit chain.</p>}
        {!mayTest && guarded && <p className="min-w-0 flex-1 text-cell text-muted max-md:basis-full">You see everything that {who} sees. Many people share this demo, so changes are switched off.</p>}
        {/* On a phone the longer titles leave no room beside them, and those people have walls of their own to run into. */}
        {mayTest && <div className={`max-md:flex-1 ${current.title === titleOf(current.role) ? "" : "max-md:hidden"}`}><TestDenied demo={demo} /></div>}
      </div>
      <ErrorNote error={error} className="mt-2" />
    </div>
  );
}

/**
 * The one place where the app sends a request that it knows will be refused. The server checks the permission before it
 * reads the body, and the body is empty, so nobody is invited even if the role has gained the permission meanwhile.
 */
function TestDenied({ demo }: { demo: Demo }) {
  const { api, path } = useCompany();
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ denied: boolean; error: unknown; id: number } | null>(null);
  async function attempt() {
    setBusy(true);
    const error: unknown = await api.call(`${path}/invitations`, { method: "POST", body: {}, expectRefusal: true }).then(() => null, (caught: unknown) => caught);
    setAnswer({ denied: error instanceof ApiError && error.status === 403, error, id: Date.now() });
    if (error instanceof ApiError && error.status === 403) cue("deny");
    setBusy(false);
  }
  const watcher = demo.people.find(({ role, current }) => role === "owner" && !current);
  return (
    <>
      <Button className="rounded-full! max-md:w-full" busy={busy} onClick={() => void attempt()}>{!busy && <ShieldAlert className="size-4 text-threat" aria-hidden />}Test Unauthorized Action</Button>
      {answer && (answer.denied ? (
        <Toast key={answer.id} icon={<ShieldX className="size-6 text-threat" aria-hidden />} title="Access Denied — Logged to Audit Chain" onClose={() => setAnswer(null)}
          action={watcher && <Button disabled={demo.busy} onClick={() => demo.switchTo(watcher.email)}>See the alert as Owner</Button>}>
          The server answered 403 to an invitation sent as {demo.current.title}.
        </Toast>
      ) : (
        <Toast key={answer.id} icon={<ShieldAlert className="size-6 text-gold" aria-hidden />} title="No refusal this time" onClose={() => setAnswer(null)}>
          {answer.error instanceof ApiError ? answer.error.message : "The server did not refuse the request."}
        </Toast>
      ))}
    </>
  );
}
