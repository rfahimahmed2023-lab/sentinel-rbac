import { useQueryClient } from "@tanstack/react-query";
import { Laptop, Smartphone } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../api/client";
import { useApi, useMe, useSession, useSessions } from "../api/context";
import type { Session } from "../api/types";
import { describeDevice, formatAgo, formatClock, formatTime, visible } from "../lib/format";
import { useCountdown, usePageTitle } from "../lib/hooks";
import { Accent, Badge, PageHeader } from "../ui/bits";
import { Button } from "../ui/button";
import { AlertDialog } from "../ui/dialog";
import { Field, NewPasswordField } from "../ui/field";
import { errorText, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

export function SecurityPage() {
  usePageTitle("Security & sessions");
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Active <Accent>Sessions.</Accent></>}>Your devices and your password. Both apply to every company you belong to.</PageHeader>
      <div className="grid items-start gap-10 xl:grid-cols-[1fr_440px]"><Devices />{useSession().demo ? <DemoPassword /> : <ChangePassword />}</div>
    </div>
  );
}

function Devices() {
  const api = useApi();
  const queryClient = useQueryClient();
  const { data, error, refetch } = useSessions();
  const user = useMe().data?.user;
  const { demo } = useSession();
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
                      <div className="flex flex-wrap gap-x-4 text-cell font-medium text-muted"><span className="data">{session.ip ?? (demo ? "Address masked in the demo" : "Unknown address")}</span><span title={formatTime(session.lastSeenAt)}>Last active {formatAgo(session.lastSeenAt)}</span><span>Signed in {formatAgo(session.createdAt)}</span></div>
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

const DemoPassword = () => (
  <section className="space-y-5">
    <h2 className="text-section">Change password</h2>
    <p className="panel p-6 text-cell text-muted">Every visitor of the demo signs in with the same password, so it stays as it is. For the same reason you see only your own visit here. In your own workspace this is where you choose a new password and sign out lost devices.</p>
  </section>
);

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
