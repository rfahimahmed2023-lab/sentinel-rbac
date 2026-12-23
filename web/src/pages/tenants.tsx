import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { Fingerprint, KeyRound, LockKeyhole, Plus } from "lucide-react";
import { useApi, useCompanyChange, useMe, useOwnMembership, usePermissions, useSession } from "../api/context";
import type { Company } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { type BiometricChallenge, biometricLabel, isBiometricAvailable, runPlatformBiometricAssertion } from "../lib/biometric";
import { usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { Accent, Badge, CopyText, PageHeader } from "../ui/bits";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field } from "../ui/field";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";

export function TenantsPage() {
  usePageTitle("Tenants & realms");
  const { organizationId } = useSession();
  const { data, error, refetch } = useMe();
  const [dialog, setDialog] = useState<{ mode: "create" } | { mode: "rename" | "close"; company: Company } | null>(null);
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Tenants &amp; <Accent>Realms.</Accent></>} actions={<Button look="primary" onClick={() => setDialog({ mode: "create" })}><Plus className="size-4" aria-hidden />New company</Button>}>
        Each company is separate, with its own people, roles and audit chain. You act in one at a time.
      </PageHeader>
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : !data ? <div className="panel"><SkeletonRows rows={3} /></div>
        : data.organizations.length === 0 ? <div className="panel"><Empty title="You are not in any company">Create one, or open the link in an invitation email.</Empty></div>
        : <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">{data.organizations.map((company) => (
            <CompanyCard
              key={company.id}
              company={company}
              active={company.id === organizationId}
              onRename={() => setDialog({ mode: "rename", company })}
              onClose={() => setDialog({ mode: "close", company })}
            />
          ))}</ul>}
      {dialog?.mode === "create" ? <CreateDialog onClose={() => setDialog(null)} />
        : dialog?.mode === "rename" ? <RenameDialog company={dialog.company} onClose={() => setDialog(null)} />
        : dialog?.mode === "close" ? <CloseDialog company={dialog.company} onClose={() => setDialog(null)} />
        : null}
    </div>
  );
}

function CompanyCard({ company, active, onRename, onClose }: { company: Company; active: boolean; onRename: () => void; onClose: () => void }) {
  const api = useApi();
  const own = useOwnMembership();
  const permissions = usePermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isOwner = own ? mainRole(own) === "owner" : false;
  async function open() {
    setBusy(true);
    setError(null);
    await api.switchCompany(company.id).catch(setError);
    setBusy(false);
  }
  return (
    <li className={`${active ? "" : "spot"} flex min-h-[176px] min-w-0 flex-col gap-6 rounded-card border bg-panel p-6 shadow-[var(--panel-shadow)] ${active ? "border-gold" : "border-line"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="truncate text-section">{company.name}</h2><div className="flex items-center gap-1"><span className="data truncate text-muted">{company.slug}</span><CopyText text={company.id} label="company id" /></div></div>
        {active && <Badge tone="gold">Active</Badge>}
      </div>
      <div className="mt-auto flex min-h-8 flex-wrap items-center justify-between gap-3">
        {active ? (
          <>
            {own ? <RoleBadge role={mainRole(own)} /> : <span className="skeleton h-4 w-16" />}
            <div className="flex items-center gap-2">
              {permissions?.has("org.manage") && <Button onClick={onRename}>Rename</Button>}
              {isOwner && permissions?.has("org.manage") && <Button look="danger" onClick={onClose}>Delete</Button>}
            </div>
          </>
        ) : <Button onClick={() => void open()} busy={busy}>Switch to this company</Button>}
      </div>
      <ErrorNote error={error} />
    </li>
  );
}

const NameForm = ({ title, confirm, initial = "", busy, error, onSubmit, onClose }: { title: string; confirm: string; initial?: string; busy: boolean; error: unknown; onSubmit: (name: string) => void; onClose: () => void }) => {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <form className="contents" onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(name); }}>
        <ModalBody className="space-y-4"><Field label="Company name" required maxLength={100} autoComplete="organization" data-autofocus value={name} onChange={(e) => setName(e.target.value)} /><ErrorNote error={error} /></ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={busy}>{confirm}</Button></ModalActions>
      </form>
    </Modal>
  );
};

function CreateDialog({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function create(name: string) {
    setBusy(true);
    setError(null);
    try {
      const company = await api.call<Company>("/v1/orgs", { method: "POST", body: { name } });
      onClose();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await api.switchCompany(company.id);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }
  return <NameForm title="New company" confirm="Create company" busy={busy} error={error} onSubmit={(name) => void create(name)} onClose={onClose} />;
}

function RenameDialog({ company, onClose }: { company: Company; onClose: () => void }) {
  const queryClient = useQueryClient();
  const rename = useCompanyChange((api, path, name: string) => api.call(path, { method: "PATCH", body: { name } }), {
    onSuccess: () => { onClose(); return queryClient.invalidateQueries({ queryKey: ["me"] }); },
  });
  return <NameForm title="Rename company" confirm="Rename" initial={company.name} busy={rename.isPending} error={rename.error} onSubmit={(name) => rename.mutate(name)} onClose={onClose} />;
}

function CloseDialog({ company, onClose }: { company: Company; onClose: () => void }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [biometricReady, setBiometricReady] = useState<boolean | null>(null);
  const [stage, setStage] = useState<"idle" | "password" | "biometric" | "closing">("idle");
  const [error, setError] = useState<unknown>(null);
  const label = biometricLabel();
  const matches = confirm.trim() === company.name || confirm.trim() === company.slug;
  const busy = stage !== "idle";
  const canProceed = matches && agreed && Boolean(password) && (useRecovery ? recoveryCode.trim().length >= 8 : biometricReady !== false);

  useEffect(() => {
    let active = true;
    void isBiometricAvailable().then((available) => {
      if (active) setBiometricReady(available);
    });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canProceed) return;
    setError(null);
    try {
      // Step 1: Verify Owner password directly.
      setStage("password");
      await api.confirmPassword(password);

      // Step 2: Cryptographic biometric assertion (Touch ID / Face ID / Fingerprint / OS PIN) OR single-use Recovery Code.
      setStage("biometric");
      let biometricToken: string;
      if (useRecovery) {
        const res = await api.call<{ biometricToken: string; expiresIn: number }>("/v1/auth/biometric/recover", {
          method: "POST",
          stepUp: true,
          body: { code: recoveryCode.trim() },
        });
        biometricToken = res.biometricToken;
      } else {
        const challenge = await api.call<BiometricChallenge>("/v1/auth/biometric/challenge", { method: "POST", stepUp: true });
        const proof = await runPlatformBiometricAssertion(challenge);
        const res = await api.call<{ biometricToken: string; expiresIn: number }>(
          "/v1/auth/biometric/verify",
          { method: "POST", stepUp: true, body: { challengeId: challenge.challengeId, ...proof } },
        );
        biometricToken = res.biometricToken;
      }

      // Step 3: Execute Owner-only company deletion with both proofs.
      setStage("closing");
      await api.call(`/v1/orgs/${company.id}`, {
        method: "DELETE",
        body: { confirm: confirm.trim() },
        stepUp: true,
        biometricToken,
      });
      onClose();
      await api.restore();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    } catch (caught) {
      setError(caught);
      setStage("idle");
    }
  }

  const buttonText = stage === "password" ? "Verifying password…"
    : stage === "biometric" ? (useRecovery ? "Checking recovery code…" : `Waiting for ${label}…`)
    : stage === "closing" ? "Deleting company…"
    : useRecovery ? "Verify Password & Recovery Code" : `Verify Password & ${label}`;

  return (
    <Modal title="Delete company" onClose={onClose} alert>
      <form className="contents" onSubmit={(event) => void submit(event)}>
        <ModalBody className="space-y-4">
          <p className="text-cell text-muted">
            Closing <span className="font-semibold text-ink">{company.name}</span> immediately removes it from Heimdall for everyone:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-cell text-muted">
            <li>Every member loses access and all active company sessions are signed out.</li>
            <li>All pending invitations are cancelled.</li>
            <li>The immutable SHA-256 audit chain and external anchors remain preserved for compliance.</li>
          </ul>
          <div className="rounded-control border border-line bg-hover/60 p-3 text-cell text-muted">
            <p className="font-semibold text-ink">Two-step Owner authorization required:</p>
            <ol className="mt-1 list-decimal space-y-0.5 pl-5">
              <li>Enter your Owner password below.</li>
              <li>Approve with your registered <span className="font-medium text-ink">{label}</span> (or an emergency recovery code).</li>
            </ol>
          </div>
          {biometricReady === false && !useRecovery && (
            <ErrorNote>This device does not have platform biometrics enabled. Switch to a single-use recovery code below or open Heimdall on a registered device.</ErrorNote>
          )}
          <Field
            label={`Type "${company.name}" or "${company.slug}" to confirm`}
            required
            maxLength={100}
            data-autofocus
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          <Field
            label="Owner password (Step 1 of 2)"
            icon={LockKeyhole}
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {useRecovery && (
            <Field
              label="Single-use recovery code (Step 2 of 2)"
              icon={KeyRound}
              placeholder="XXXX-XXXX-XXXX"
              required
              maxLength={32}
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value)}
            />
          )}
          <button
            type="button"
            className="text-left text-caption font-medium text-gold underline-offset-2 hover:underline"
            onClick={() => { setUseRecovery((v) => !v); setError(null); }}
          >
            {useRecovery ? `Use ${label} instead` : `Can’t use ${label} right now (cut finger / dark room)? Use a recovery code`}
          </button>
          <label className="flex cursor-pointer items-start gap-2.5 text-cell text-muted">
            <input type="checkbox" className="mt-1 size-4 accent-[var(--color-threat)]" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>I understand this permanently closes the company and revokes access for every member.</span>
          </label>
          <ErrorNote error={error} />
        </ModalBody>
        <ModalActions>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" look="danger" busy={busy} disabled={!canProceed}>
            {!busy && (useRecovery ? <KeyRound className="size-4" aria-hidden /> : <Fingerprint className="size-4" aria-hidden />)}
            {buttonText}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
}
