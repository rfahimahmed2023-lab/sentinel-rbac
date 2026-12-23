import { useQueryClient } from "@tanstack/react-query";
import { Laptop, Smartphone, Trash2, Upload } from "lucide-react";
import { type DragEvent, type FormEvent, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { useApi, useHealth, useMe, useOwnMembership, useSessions, useSetAvatar } from "../api/context";
import type { Session } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { describeDevice, formatAgo, formatClock, formatTime, visible } from "../lib/format";
import { useCountdown, usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { squarePicture } from "../lib/picture";
import { Accent, Badge, Dot, PageHeader } from "../ui/bits";
import { Button } from "../ui/button";
import { AlertDialog } from "../ui/dialog";
import { Field, NewPasswordField } from "../ui/field";
import { errorText, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

export function SecurityPage() {
  usePageTitle("Security & sessions");
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Active <Accent>Sessions.</Accent></>} actions={<Health />}>Your own profile, devices and password. These apply to every company you belong to.</PageHeader>
      <Profile />
      <div className="grid items-start gap-10 xl:grid-cols-[1fr_440px]"><Devices /><ChangePassword /></div>
    </div>
  );
}

/** Click or drop. The picture is cropped and shrunk in the browser, so only a small square ever leaves it. */
function Profile() {
  const { data } = useMe();
  const own = useOwnMembership();
  const save = useSetAvatar();
  const input = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const user = data?.user;
  const busy = preparing || save.isPending;

  async function take(file: File | undefined) {
    if (!file || busy) return;
    setProblem(null);
    setPreparing(true);
    try { save.mutate(await squarePicture(file)); } catch (error) { setProblem(error instanceof Error ? error.message : "That did not work."); }
    setPreparing(false);
  }
  const holdsFile = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return (
    <section aria-labelledby="profile-title" className={`panel spot p-6 transition-colors duration-150 ${over ? "border-champagne! bg-hover!" : ""}`}
      onDragOver={(event) => { if (holdsFile(event)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => { if (holdsFile(event)) { event.preventDefault(); setOver(false); void take(event.dataTransfer.files[0]); } }}>
      <h2 id="profile-title" className="text-section">Profile &amp; Identity</h2>
      <div className="mt-5 flex flex-col gap-5 md:flex-row md:items-center">
        {!user ? <span className="skeleton size-16 rounded-full!" /> : (
          <div className="flex min-w-0 flex-1 items-center gap-5">
            <UserAvatar name={user.name} url={user.avatarUrl} size={64} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="truncate text-[18px] font-semibold">{user.name}</span>{own && <Badge tone="gold"><RoleBadge role={mainRole(own)} /></Badge>}</div>
              <div className="truncate text-cell font-medium text-muted">{user.email}</div>
            </div>
          </div>
        )}
        <div className="flex flex-col gap-2 md:items-end">
          <div className="flex flex-wrap gap-2.5">
            <Button busy={busy} disabled={!user} onClick={() => input.current?.click()}>{!busy && <Upload className="size-4" aria-hidden />}Upload Photo</Button>
            {user?.avatarUrl && <Button look="ghost" disabled={busy} onClick={() => { setProblem(null); save.mutate(null); }}><Trash2 className="size-4" aria-hidden />Remove</Button>}
          </div>
          <p className="text-caption font-medium text-muted">{over ? "Drop it here." : "Or drop a picture here. It is cropped to a square before it is sent."}</p>
        </div>
        <input ref={input} type="file" accept="image/*" aria-label="Profile photo" className="sr-only" tabIndex={-1} onChange={(event) => { void take(event.target.files?.[0]); event.target.value = ""; }} />
      </div>
      <ErrorNote error={problem ? null : save.error} className="mt-3">{problem}</ErrorNote>
    </section>
  );
}

function Health() {
  const { data } = useHealth();
  return (
    <span role="status" className="control inline-flex items-center gap-2 rounded-full border border-line px-4 text-cell">
      <Dot tone={!data ? "neutral" : data.ok ? "verified" : "threat"} />{!data ? "Checking the API" : data.ok ? "API operational" : "API not available"}
      {data?.ok && <span className="data text-muted">{data.ms} ms</span>}
    </span>
  );
}

function Devices() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { data, error, refetch } = useSessions();
  const user = useMe().data?.user;
  const [ending, setEnding] = useState<Session | null>(null);
  async function end(session: Session) {
    await api.call(`/v1/auth/sessions/${session.id}`, { method: "DELETE" });
    await queryClient.invalidateQueries({ queryKey: ["sessions"] });
  }
  return (
    <section className="min-w-0 space-y-5">
      <h2 className="text-section">Signed-in devices</h2>
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
        <div className="panel">
          {!data ? <SkeletonRows rows={3} /> : (
            <ul className="divide-y divide-line">
              {data.map((session) => {
                const Icon = /iPhone|Android|Mobile/.test(session.userAgent ?? "") ? Smartphone : Laptop;
                return (
                  <li key={session.id} className="flex items-start gap-4 px-6 py-5">
                    {user && <UserAvatar name={user.name} url={user.avatarUrl} size={40} />}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2"><Icon className="size-[18px] shrink-0 text-muted" aria-hidden /><span className="font-semibold" title={visible(session.userAgent ?? "")}>{describeDevice(session.userAgent)}</span>{session.current && <Badge tone="gold">This device</Badge>}</div>
                      <div className="flex flex-wrap gap-x-4 text-cell font-medium text-muted"><span className="data">{session.ip ?? "Unknown address"}</span><span title={formatTime(session.lastSeenAt)}>Last active {formatAgo(session.lastSeenAt)}</span><span>Signed in {formatAgo(session.createdAt)}</span></div>
                    </div>
                    {!session.current && <Button look="danger" onClick={() => setEnding(session)}>Revoke</Button>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {ending && <AlertDialog title="Revoke device" confirm="Revoke" onClose={() => setEnding(null)} onConfirm={() => end(ending)}><p>{describeDevice(ending.userAgent)} at <span className="data text-ink">{ending.ip}</span> is signed out at once. If you do not recognize it, change your password as well.</p></AlertDialog>}
    </section>
  );
}

function ChangePassword() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const locked = useCountdown(lockedUntil);
  const code = error instanceof ApiError ? error.code : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setDone(false);
    setError(null);
    try {
      await api.call("/v1/auth/password/change", { method: "POST", body: { currentPassword: current, newPassword: next } });
      setCurrent("");
      setNext("");
      setDone(true);
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
    } catch (caught) {
      if (caught instanceof ApiError && caught.retryAfterSeconds) setLockedUntil(Date.now() + caught.retryAfterSeconds * 1000);
      else setError(caught);
    }
    setBusy(false);
  }
  return (
    <section className="space-y-5">
      <h2 className="text-section">Change password</h2>
      <form onSubmit={submit} className="panel space-y-5 p-6">
        <p className="text-cell text-muted">Your other devices are signed out at once. This one stays signed in.</p>
        <Field label="Current password" type="password" autoComplete="current-password" required maxLength={128} value={current} onChange={(e) => setCurrent(e.target.value)} error={code === "wrong_password" ? errorText(error) : null} />
        <NewPasswordField label="New password" value={next} onChange={setNext} error={code === "password_leaked" ? "This password appears in known data leaks. Choose a different one." : null} />
        {locked > 0 && <ErrorNote>Too many attempts. Try again in {formatClock(locked)}.</ErrorNote>}
        {code !== "wrong_password" && code !== "password_leaked" && <ErrorNote error={error} />}
        {done && <p role="status" className="text-cell text-verified">Password changed. Your other devices are signed out.</p>}
        <Button type="submit" look="primary" busy={busy} disabled={locked > 0} className="w-full">Change password</Button>
      </form>
    </section>
  );
}
