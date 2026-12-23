import { Building2, Trash2, Upload } from "lucide-react";
import { type DragEvent, type ReactNode, useRef, useState } from "react";
import { Link } from "react-router";
import { useActiveCompany, useApi, useMe, useOwnMembership, useSession, useSetAvatar } from "../api/context";
import type { Company } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { formatDay } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { squarePicture } from "../lib/picture";
import { Accent, Badge, PageHeader } from "../ui/bits";
import { Button, buttonStyle } from "../ui/button";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

export function ProfilePage() {
  usePageTitle("Profile & identity");
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Profile &amp; <Accent>Identity.</Accent></>}>Who you are to everyone you work with, in every company you belong to.</PageHeader>
      <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"><Identity /><Companies /></div>
    </div>
  );
}

/** Click or drop. The picture is cropped and shrunk in the browser, so only a small square ever leaves it. */
function Identity() {
  const { data, error, refetch } = useMe();
  const own = useOwnMembership();
  const company = useActiveCompany();
  const save = useSetAvatar();
  const { demo } = useSession();
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const user = data?.user;
  const busy = preparing || save.isPending;

  async function take(file: File | undefined) {
    if (!file || busy || demo) return;
    setProblem(null);
    setPreparing(true);
    try { save.mutate(await squarePicture(file)); } catch (error) { setProblem(error instanceof Error ? error.message : "That did not work."); }
    setPreparing(false);
  }
  const holdsFile = (event: DragEvent) => !demo && event.dataTransfer.types.includes("Files");
  if (error && !user) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  return (
    <section aria-label="Profile & Identity" className={`panel spot transition-colors duration-150 ${over ? "border-champagne! bg-hover!" : ""}`}
      onDragOver={(event) => { if (holdsFile(event)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => { if (holdsFile(event)) { event.preventDefault(); setOver(false); void take(event.dataTransfer.files[0]); } }}>
      <div className="flex flex-col items-center gap-5 px-6 pt-9 pb-7 text-center">
        <span className={`rounded-full p-1.5 ring-1 transition-shadow duration-150 ${over ? "ring-2 ring-champagne" : "ring-champagne/60"}`}>
          {user ? <UserAvatar name={user.name} url={user.avatarUrl} size={132} /> : <span className="skeleton block size-[132px] rounded-full!" />}
        </span>
        {!demo && <div className="flex flex-wrap justify-center gap-2.5">
          <Button busy={busy} disabled={!user} onClick={() => input.current?.click()}>{!busy && <Upload className="size-4" aria-hidden />}Upload Photo</Button>
          {user?.avatarUrl && <Button look="ghost" disabled={busy} onClick={() => { setProblem(null); save.mutate(null); }}><Trash2 className="size-4" aria-hidden />Remove</Button>}
        </div>}
        <p className="max-w-[40ch] text-caption font-medium text-muted">{demo ? "Many people share this demo account, so nobody can change its photo. In your own workspace you can add one here." : over ? "Drop it here." : "Or drop a picture anywhere on this card. It is cropped to a square before it is sent."}</p>
        <ErrorNote error={problem ? null : save.error}>{problem}</ErrorNote>
        {!demo && <input ref={input} type="file" accept="image/*" aria-label="Profile photo" className="sr-only" tabIndex={-1} onChange={(event) => { void take(event.target.files?.[0]); event.target.value = ""; }} />}
      </div>
      <dl className="divide-y divide-line border-t border-line">
        <Fact label="Full name">{user?.name ?? "…"}</Fact>
        <Fact label="Email">{user?.email ?? "…"}</Fact>
        {own && <Fact label="Role"><Badge tone="gold"><RoleBadge role={mainRole(own)} /></Badge>{company && <span className="font-medium text-muted">at {company.name}</span>}</Fact>}
        {own && <Fact label="Member since">{formatDay(own.joinedAt)}</Fact>}
      </dl>
    </section>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[100px_1fr] items-center gap-3 px-6 sm:grid-cols-[116px_1fr] sm:gap-4 py-4 text-cell"><dt className="text-muted">{label}</dt><dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-semibold [overflow-wrap:anywhere]">{children}</dd></div>
);

/** The API tells the role in the open company only. The others show theirs once they are open. */
function Companies() {
  const api = useApi();
  const me = useMe().data;
  const active = useActiveCompany();
  const own = useOwnMembership();
  const [going, setGoing] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  function open(company: Company) {
    setGoing(company.id);
    setError(null);
    api.switchCompany(company.id).catch((caught: unknown) => { setError(caught); setGoing(null); });
  }
  return (
    <section aria-label="Company memberships" className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-section">Company memberships</h2><Link to="/tenants" className={buttonStyle("ghost")}>Manage companies</Link></div>
      <div className="panel">
        {!me ? <SkeletonRows rows={2} /> : me.organizations.length === 0 ? <Empty title="No company yet">Create one, or ask an Owner or Admin for an invitation.</Empty> : (
          <ul className="divide-y divide-line">
            {me.organizations.map((company) => (
              <li key={company.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-6 py-5">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-control border border-line text-muted"><Building2 className="size-5" aria-hidden /></span>
                <span className="min-w-0 flex-1 basis-[160px]"><span className="block truncate font-semibold">{company.name}</span><span className="data block truncate text-muted">{company.slug}</span></span>
                {company.id === active?.id
                  ? <span className="flex items-center gap-2.5">{own && <RoleBadge role={mainRole(own)} />}<Badge tone="gold">Open now</Badge></span>
                  : <Button busy={going === company.id} disabled={going !== null} onClick={() => open(company)}>Open<span className="sr-only"> {company.name}</span></Button>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <ErrorNote error={error} />
    </section>
  );
}
