import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Download, Fingerprint, KeyRound, Laptop, LockKeyhole, RefreshCw, Smartphone } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiError } from "../api/client";
import { type SavedBiometric, useApi, useBiometrics, useMe, useSession, useSessions } from "../api/context";
import { useStepUp } from "../auth/step-up";
import type { Session } from "../api/types";
import { type BiometricChallenge, biometricLabel, isBiometricAvailable, runPlatformBiometric, runPlatformBiometricAssertion } from "../lib/biometric";
import { describeDevice, formatAgo, formatClock, formatTime, visible } from "../lib/format";
import { useCountdown, usePageTitle } from "../lib/hooks";
import { Accent, Badge, PageHeader } from "../ui/bits";
import { Button } from "../ui/button";
import { AlertDialog, Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field, NewPasswordField } from "../ui/field";
import { errorText, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

export function SecurityPage() {
  usePageTitle("Security & sessions");
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Active <Accent>Sessions.</Accent></>}>Your devices and your password. Both apply to every company you belong to.</PageHeader>
      <div className="grid items-start gap-10 xl:grid-cols-[1fr_440px]"><div className="space-y-10"><Devices />{!useSession().demo && <Biometrics />}</div>{useSession().demo ? <DemoPassword /> : <ChangePassword />}</div>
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


function Biometrics() {
  const api = useApi();
  const queryClient = useQueryClient();
  const confirmPassword = useStepUp();
  const { data, error, refetch } = useBiometrics();
  const recovery = useQuery({
    queryKey: ["recovery-codes"],
    queryFn: () => api.call<{ total: number; remaining: number }>("/v1/auth/recovery-codes"),
  });
  const [busy, setBusy] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<SavedBiometric | null>(null);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const label = biometricLabel();

  async function enroll() {
    setBusy(true);
    setActionError(null);
    try {
      const available = await isBiometricAvailable();
      if (!available) throw new Error(`No platform biometric hardware (${label}) is available on this device.`);
      await confirmPassword();
      let biometricToken: string | undefined;
      if (data && data.length > 0) {
        const verifyChallenge = await api.call<BiometricChallenge>("/v1/auth/biometric/challenge", { method: "POST", stepUp: true });
        const assertion = await runPlatformBiometricAssertion(verifyChallenge);
        const verified = await api.call<{ biometricToken: string }>("/v1/auth/biometric/verify", {
          method: "POST", stepUp: true, body: { challengeId: verifyChallenge.challengeId, ...assertion },
        });
        biometricToken = verified.biometricToken;
      }
      const challenge = await api.call<BiometricChallenge>("/v1/auth/biometrics/challenge", {
        method: "POST", stepUp: true, ...(biometricToken ? { biometricToken } : {}),
      });
      const proof = await runPlatformBiometric(challenge);
      const deviceName = `${describeDevice(navigator.userAgent)} (${label})`;
      const enrolled = await api.call<SavedBiometric & { recoveryCodes?: string[] }>("/v1/auth/biometrics/enroll", {
        method: "POST",
        stepUp: true,
        ...(biometricToken ? { biometricToken } : {}),
        body: { challengeId: challenge.challengeId, deviceName, ...proof },
      });
      if (enrolled.recoveryCodes?.length) {
        setFreshCodes(enrolled.recoveryCodes);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["biometrics"] }),
        queryClient.invalidateQueries({ queryKey: ["recovery-codes"] }),
      ]);
    } catch (caught) {
      if (!(caught instanceof Error && caught.message === "cancelled")) setActionError(caught);
    }
    setBusy(false);
  }

  async function regenerateCodes() {
    setRegenBusy(true);
    setActionError(null);
    try {
      await confirmPassword();
      let biometricToken: string | undefined;
      if (data && data.length > 0) {
        const verifyChallenge = await api.call<BiometricChallenge>("/v1/auth/biometric/challenge", { method: "POST", stepUp: true });
        const assertion = await runPlatformBiometricAssertion(verifyChallenge);
        const verified = await api.call<{ biometricToken: string }>("/v1/auth/biometric/verify", {
          method: "POST", stepUp: true, body: { challengeId: verifyChallenge.challengeId, ...assertion },
        });
        biometricToken = verified.biometricToken;
      }
      const { recoveryCodes } = await api.call<{ recoveryCodes: string[] }>("/v1/auth/recovery-codes/regenerate", {
        method: "POST",
        stepUp: true,
        ...(biometricToken ? { biometricToken } : {}),
      });
      setFreshCodes(recoveryCodes);
      await queryClient.invalidateQueries({ queryKey: ["recovery-codes"] });
    } catch (caught) {
      if (!(caught instanceof Error && caught.message === "cancelled")) setActionError(caught);
    }
    setRegenBusy(false);
  }



  function copyCodes() {
    if (!freshCodes) return;
    void navigator.clipboard.writeText(freshCodes.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function downloadCodes() {
    if (!freshCodes) return;
    const content = [
      "Heimdall Emergency Biometric Recovery Codes",
      "Each code works ONCE (in addition to your password) if Touch ID / Face ID fails (cut finger, dark room, or lost device).",
      "Store these offline in a password manager or printed safe copy.",
      "",
      ...freshCodes,
      "",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "heimdall-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-section">Saved biometrics</h2>
          <p className="text-cell text-muted">Register {label} on one or more devices. Only a cryptographic public key is stored — raw fingerprints or face scans never leave your device.</p>
        </div>
        <Button look="primary" busy={busy} onClick={() => void enroll()}><Fingerprint className="size-4" aria-hidden />Save {label}</Button>
      </div>
      <ErrorNote error={actionError} />
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
        <div className="panel">
          {!data ? <SkeletonRows rows={2} /> : data.length === 0 ? (
            <div className="p-6 text-cell text-muted">No biometric device saved yet. Register one above to strengthen high-security actions and generate emergency recovery codes.</div>
          ) : (
            <ul className="divide-y divide-line">
              {data.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-4 px-6 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <Fingerprint className="size-5 shrink-0 text-gold" aria-hidden />
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{item.deviceName}</div>
                      <div className="text-caption text-muted">Added {formatAgo(item.createdAt)}{item.lastUsedAt ? ` · Last used ${formatAgo(item.lastUsedAt)}` : ""}</div>
                    </div>
                  </div>
                  <Button look="danger" onClick={() => setRemoving(item)}>Remove</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="panel flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="flex min-w-0 items-start gap-3">
          <KeyRound className="mt-0.5 size-5 shrink-0 text-gold" aria-hidden />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold text-ink">Emergency recovery codes</h3>
              {recovery.data && (
                <Badge tone={recovery.data.remaining > 2 ? "verified" : recovery.data.remaining > 0 ? "gold" : "threat"}>
                  {recovery.data.remaining} of {recovery.data.total || 8} left
                </Badge>
              )}
            </div>
            <p className="text-cell text-muted">
              Backup for cut fingers, dark-room Face ID failures, or lost devices. Each code works once alongside your password and logs a critical audit alert.
            </p>
          </div>
        </div>
        <Button busy={regenBusy} onClick={() => void regenerateCodes()}>
          <RefreshCw className="size-4" aria-hidden />
          {recovery.data?.total ? "Regenerate 8 codes" : "Generate 8 codes"}
        </Button>
      </div>

      {removing && (
        <RemoveBiometricDialog
          item={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => void queryClient.invalidateQueries({ queryKey: ["biometrics"] })}
        />
      )}
      {freshCodes && (
        <Modal title="Save your emergency recovery codes" onClose={() => setFreshCodes(null)}>
          <ModalBody className="space-y-4">
            <p className="text-cell text-muted">
              These 8 single-use codes are shown <strong className="text-ink">only once</strong>. Use one alongside your password if Touch ID or Face ID cannot read your finger or face.
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-control border border-line bg-hover/60 p-4 font-mono text-cell font-semibold text-ink">
              {freshCodes.map((code) => <div key={code} className="select-all text-center">{code}</div>)}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={copyCodes}>{copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}{copied ? "Copied" : "Copy all"}</Button>
              <Button onClick={downloadCodes}><Download className="size-4" aria-hidden />Download .txt</Button>
            </div>
          </ModalBody>
          <ModalActions>
            <Button look="primary" onClick={() => setFreshCodes(null)}>I have saved these codes</Button>
          </ModalActions>
        </Modal>
      )}
    </section>
  );
}

function RemoveBiometricDialog({ item, onClose, onRemoved }: { item: SavedBiometric; onClose: () => void; onRemoved: () => void }) {
  const api = useApi();
  const [password, setPassword] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const label = biometricLabel();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || (useRecovery && recoveryCode.trim().length < 8)) return;
    setBusy(true);
    setError(null);
    try {
      await api.confirmPassword(password);
      let biometricToken: string;
      if (useRecovery) {
        const res = await api.call<{ biometricToken: string }>("/v1/auth/biometric/recover", {
          method: "POST", stepUp: true, body: { code: recoveryCode.trim() },
        });
        biometricToken = res.biometricToken;
      } else {
        const challenge = await api.call<BiometricChallenge>("/v1/auth/biometric/challenge", { method: "POST", stepUp: true });
        const proof = await runPlatformBiometricAssertion(challenge);
        const res = await api.call<{ biometricToken: string }>("/v1/auth/biometric/verify", {
          method: "POST", stepUp: true, body: { challengeId: challenge.challengeId, ...proof },
        });
        biometricToken = res.biometricToken;
      }
      await api.call(`/v1/auth/biometrics/${item.id}`, { method: "DELETE", stepUp: true, biometricToken });
      onRemoved();
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }

  return (
    <Modal title="Remove biometric device" onClose={onClose} alert>
      <form className="contents" onSubmit={(e) => void submit(e)}>
        <ModalBody className="space-y-4">
          <p className="text-cell text-muted">
            Remove <span className="font-medium text-ink">{item.deviceName}</span>? Both your password and a biometric check (or recovery code) are required.
          </p>
          <Field label="Password (Step 1 of 2)" icon={LockKeyhole} type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
          {useRecovery && (
            <Field label="Single-use recovery code (Step 2 of 2)" icon={KeyRound} placeholder="XXXX-XXXX-XXXX" required maxLength={32} value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} />
          )}
          <button type="button" className="text-left text-caption font-medium text-gold underline-offset-2 hover:underline" onClick={() => { setUseRecovery((v) => !v); setError(null); }}>
            {useRecovery ? `Use ${label} instead` : `Can’t use ${label}? Use a single-use recovery code`}
          </button>
          <ErrorNote error={error} />
        </ModalBody>
        <ModalActions>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" look="danger" busy={busy} disabled={!password || (useRecovery && recoveryCode.trim().length < 8)}>
            Verify &amp; Remove
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
}
