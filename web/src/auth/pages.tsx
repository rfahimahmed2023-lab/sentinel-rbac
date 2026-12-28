import { Building2, Compass, Fingerprint, KeyRound, LockKeyhole, Mail, UserRound } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { LoginMfaChallenge } from "../api/client";
import { useApi, useMe, useSession } from "../api/context";
import { biometricLabel, isInAppBrowser, runPlatformBiometricAssertion } from "../lib/biometric";
import { formatClock } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { forgetLinkToken, linkToken } from "../lib/link-token";
import { Button } from "../ui/button";
import { Field, NewPasswordField } from "../ui/field";
import { ErrorNote } from "../ui/states";
import { demoAccount, openDemo } from "../lib/demo";
import { REVEAL } from "../shell/reveal";
import { AuthCard, TextLink, useAuthSubmit, useGate } from "./auth-layout";
import { PersonaGuide } from "./personas";

const WIDE = "w-full min-h-[52px]! rounded-full! text-body!";

const Lockout = ({ seconds }: { seconds: number }) => seconds > 0 && (
  <ErrorNote className="rounded-control border border-threat/40 p-3">
    Too many attempts. You can try again in <span className="data">{formatClock(seconds)}</span>. Each further failure makes the wait longer.
  </ErrorNote>
);

const leaked = (code: string | null, error: unknown) =>
  code === "password_leaked" ? "This password appears in known data leaks. Choose a different one." : code === "invalid_request" && error instanceof Error ? error.message : undefined;

const BadLink = ({ what, to, action }: { what: string; to: string; action: string }) => (
  <AuthCard title="This link does not work" intro={`${what} links work once and for a limited time. Open the newest email, or ask for a new one.`}><TextLink to={to}>{action}</TextLink></AuthCard>
);

export function LoginPage() {
  usePageTitle("Sign in");
  const api = useApi();
  const setGate = useGate();
  const { state } = useLocation() as { state: { from?: string; note?: string } | null };
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState<LoginMfaChallenge | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<unknown>(null);
  const label = biometricLabel();

  const { onSubmit, submit, busy, error, lockedFor, resetOutcome } = useAuthSubmit(async () => {
    const challenge = await api.signIn({ email, password });
    if (challenge?.mfaRequired) {
      setMfa(challenge);
      setUseRecovery(false);
      setRecoveryCode("");
      setMfaError(null);
      return "verified";
    }
    return undefined;
  }, { lockKey: email.trim().toLowerCase(), password, opens: true });

  async function verifyMfa(event: React.FormEvent) {
    event.preventDefault();
    if (!mfa) return;
    setMfaBusy(true);
    setMfaError(null);
    setGate({ state: "checking", charge: 0 });
    try {
      if (useRecovery) {
        await api.completeRecoveryLogin({ mfaToken: mfa.mfaToken, code: recoveryCode.trim() });
      } else {
        const proof = await runPlatformBiometricAssertion(mfa);
        await api.completeBiometricLogin({ mfaToken: mfa.mfaToken, challengeId: mfa.challengeId, ...proof });
      }
      setGate({ state: "open", charge: 0 });
    } catch (caught) {
      setMfaError(caught);
      setMfaBusy(false);
      setGate({ state: "denied", charge: 0 });
      setTimeout(() => setGate({ state: "verified", charge: 0 }), 1200);
    }
  }

  if (mfa) {
    return (
      <AuthCard
        title="Verify your"
        accent="Identity."
        intro={useRecovery
          ? "Enter one of your single-use emergency recovery codes to finish signing in."
          : `Password verified. Confirm with ${label} on your registered device to finish signing in.`}
      >
        <form onSubmit={(e) => void verifyMfa(e)} className="space-y-4">
          {useRecovery && (
            <Field
              label="Single-use recovery code"
              icon={KeyRound}
              placeholder="XXXX-XXXX-XXXX"
              required
              maxLength={32}
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value)}
            />
          )}
          {!useRecovery && isInAppBrowser() && !mfaError && (
            <p role="status" className="rounded-control border border-gold/40 bg-panel px-3.5 py-2.5 text-caption text-muted">
              You appear to be inside an in-app browser (such as the Google app). For security, Apple blocks Passkeys and {label} in in-app views — open <strong className="text-ink">heimdall.fahimrafi.dev</strong> in <strong className="text-ink">Safari</strong> or <strong className="text-ink">Chrome</strong> to verify.
            </p>
          )}
          <ErrorNote error={mfaError} />
          <Button type="submit" look="primary" className={WIDE} busy={mfaBusy} disabled={useRecovery && recoveryCode.trim().length < 8}>
            {!mfaBusy && (useRecovery ? <KeyRound className="size-[18px]" aria-hidden /> : <Fingerprint className="size-[18px]" aria-hidden />)}
            {useRecovery ? "Sign in with recovery code" : `Verify with ${label}`}
          </Button>
          <div className="flex flex-col items-center gap-2 text-center text-cell">
            <button
              type="button"
              className="font-medium text-gold underline-offset-2 hover:underline"
              onClick={() => { setUseRecovery((v) => !v); setMfaError(null); }}
            >
              {useRecovery ? `Use ${label} instead` : `Can’t use ${label} right now (cut finger / dark room)? Use a recovery code`}
            </button>
            <button
              type="button"
              className="text-muted hover:text-ink"
              onClick={() => { setMfa(null); setMfaError(null); resetOutcome(); setGate({ state: "idle", charge: 0 }); }}
            >
              Back to sign in
            </button>
          </div>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Enter the" accent="Gate." intro={state?.note ?? "Sign in with your work email and password."}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Email" icon={Mail} type="email" name="email" autoComplete="username" inputMode="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" icon={LockKeyhole} type="password" name="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>
          {lockedFor > 0 ? <>Locked for <span className="data">{formatClock(lockedFor)}</span></> : "Sign in"}
        </Button>
        {demoAccount() && <Button className={WIDE} disabled={busy} onClick={() => void submit(() => openDemo(api))}><Compass className="size-[18px] text-gold" aria-hidden />Explore Live Demo</Button>}
        <PersonaGuide disabled={busy} submit={submit} />
        <div className="text-center text-cell"><TextLink to="/forgot-password">Forgot your password?</TextLink></div>
      </form>
    </AuthCard>
  );
}

const CheckEmail = ({ email, what }: { email: string; what: string }) => (
  <AuthCard title="Check your email" intro={<>If <span className="break-all text-ink">{email}</span> can be used, we have sent it {what}.</>} footer={<TextLink to="/login">Back to sign in</TextLink>} />
);

export function RegisterPage() {
  usePageTitle("Create an account");
  const api = useApi();
  const [form, setForm] = useState({ name: "", organizationName: "", email: "", password: "" });
  const [sent, setSent] = useState(false);
  const { onSubmit, busy, error, lockedFor, code } = useAuthSubmit(() => api.open("/v1/auth/register", form), { password: form.password, opens: true, then: () => setSent(true), armed: sent });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  if (sent) return <CheckEmail email={form.email} what="a link to confirm it. The link works for 24 hours" />;
  const passwordError = leaked(code, error);
  return (
    <AuthCard title="Create your" accent="Company." intro="You become its first Owner. Everyone else joins by invitation.">
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Your name" icon={UserRound} autoComplete="name" required maxLength={100} value={form.name} onChange={set("name")} />
        <Field label="Company name" icon={Building2} autoComplete="organization" required maxLength={100} value={form.organizationName} onChange={set("organizationName")} />
        <Field label="Work email" icon={Mail} type="email" autoComplete="username" inputMode="email" required maxLength={254} value={form.email} onChange={set("email")} />
        <NewPasswordField pill value={form.password} onChange={(password) => setForm({ ...form, password })} error={passwordError} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && !passwordError && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>Create company</Button>
      </form>
    </AuthCard>
  );
}

export function VerifyEmailPage() {
  usePageTitle("Confirm your email");
  const api = useApi();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const { onSubmit, busy, error, lockedFor, code } = useAuthSubmit(async () => {
    await api.verifyEmail({ token: linkToken(), password });
  }, { password, opens: true, then: () => { forgetLinkToken(); return navigate("/overview", { replace: true, state: REVEAL }); } });
  if (!linkToken() || code === "invalid_link") return <BadLink what="Confirmation" to="/login" action="Sign in to get a new link" />;
  return (
    <AuthCard title="Confirm your email" intro="Enter the password you chose, to show that this account is yours.">
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Password" icon={LockKeyhole} type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>Confirm and sign in</Button>
      </form>
    </AuthCard>
  );
}

export function ForgotPasswordPage() {
  usePageTitle("Reset your password");
  const api = useApi();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { onSubmit, busy, error, lockedFor } = useAuthSubmit(async () => { await api.open("/v1/auth/password/forgot", { email }); setSent(true); });
  if (sent) return <CheckEmail email={email} what="a link to choose a new password. The link works for 5 minutes" />;
  return (
    <AuthCard title="Reset your password" intro="We will email you a link. This also works while your account is locked." footer={<TextLink to="/login">Back to sign in</TextLink>}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Email" icon={Mail} type="email" autoComplete="username" inputMode="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>Send link</Button>
      </form>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  usePageTitle("Choose a new password");
  const api = useApi();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const { onSubmit, busy, error, lockedFor, code } = useAuthSubmit(async () => {
    await api.open("/v1/auth/password/reset", { token: linkToken(), password });
    forgetLinkToken();
    await navigate("/login", { replace: true, state: { note: "Your password is changed. Sign in with the new one." } });
  }, { password });
  if (!linkToken() || code === "invalid_link") return <BadLink what="Password reset" to="/forgot-password" action="Send a new link" />;
  const passwordError = leaked(code, error);
  return (
    <AuthCard title="Choose a new password" intro="This signs you out on every device.">
      <form onSubmit={onSubmit} className="space-y-4">
        <NewPasswordField pill label="New password" value={password} onChange={setPassword} error={passwordError} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && !passwordError && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>Change password</Button>
      </form>
    </AuthCard>
  );
}

export function InvitationPage() {
  usePageTitle("Join a company");
  const { status } = useSession();
  if (!linkToken()) return <BadLink what="Invitation" to="/login" action="Go to sign in" />;
  return status === "signed-in" ? <AcceptInvitation /> : <JoinWithNewAccount />;
}

function AcceptInvitation() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const { onSubmit, busy, error, code } = useAuthSubmit(async () => {
    const { organizationId } = await api.call<{ organizationId: string }>("/v1/auth/invitations/accept", { method: "POST", body: { token: linkToken() } });
    forgetLinkToken();
    await api.switchCompany(organizationId);
    await queryClient.invalidateQueries({ queryKey: ["me"] });
    await navigate("/overview", { replace: true });
  });
  if (code === "invalid_link") return <BadLink what="Invitation" to="/overview" action="Go to the dashboard" />;
  return (
    <AuthCard title="Join a company" intro={<>You are signed in as <span className="break-all text-ink">{me?.user.email ?? "…"}</span>. The invitation must be for this address.</>}
      footer={<TextLink to="/overview">Not now</TextLink>}>
      <form onSubmit={onSubmit} className="space-y-4">
        <ErrorNote error={error} />
        <Button type="submit" look="primary" className={WIDE} busy={busy}>Join company</Button>
      </form>
    </AuthCard>
  );
}

function JoinWithNewAccount() {
  const api = useApi();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const { onSubmit, busy, error, lockedFor, code } = useAuthSubmit(async () => {
    const joined = await api.open<{ name: string }>("/v1/auth/invitations/register", { token: linkToken(), name, password });
    forgetLinkToken();
    await navigate("/login", { replace: true, state: { note: `You joined ${joined.name}. Sign in with the address the invitation was sent to.` } });
  }, { password });
  if (code === "invalid_link") return <BadLink what="Invitation" to="/login" action="Go to sign in" />;
  const passwordError = leaked(code, error);
  const signIn = <TextLink to="/login" state={{ from: "/accept-invite", note: "Sign in to accept the invitation." }}>Sign in to accept</TextLink>;
  return (
    <AuthCard title="You are invited" intro="Create an account to join. The invitation already confirms your email address." footer={<>Already have an account? {signIn}</>}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Your name" icon={UserRound} autoComplete="name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        <NewPasswordField pill value={password} onChange={setPassword} error={passwordError} />
        <Lockout seconds={lockedFor} />
        {!lockedFor && !passwordError && <ErrorNote error={error} />}
        <Button type="submit" look="primary" className={WIDE} busy={busy} disabled={lockedFor > 0}>Create account and join</Button>
      </form>
    </AuthCard>
  );
}
