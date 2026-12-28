import type { AuditEvent } from "../api/types";

const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export const formatTime = (iso: string) => time.format(new Date(iso));
export const formatDay = (iso: string) => day.format(new Date(iso));
/** 2026-12-23 05:54:00, in the reader's time zone, so a column of times lines up. */
export function formatStamp(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

export function formatAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  const [unit, size] = Math.abs(seconds) < 3600 ? ["minute", 60] as const
    : Math.abs(seconds) < 86_400 ? ["hour", 3600] as const : ["day", 86_400] as const;
  return relative.format(Math.round(seconds / size), unit);
}

export const formatClock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
/** 2:04:09, for spans that can last hours. */
export const formatSpan = (seconds: number) => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
/** 15 min, 4 hours, 1 h 30 min. */
export function formatMinutes(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return hours === 0 ? `${rest} min` : rest === 0 ? count(hours, "hour") : `${hours} h ${rest} min`;
}
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", trailingZeroDisplay: "stripIfInteger" });
export const formatMoney = (cents: number) => dollars.format(cents / 100);
/** 840 µs, 2.4 ms. */
export const formatMicros = (us: number) => (us < 1000 ? `${us}\u00a0µs` : `${(us / 1000).toFixed(1)}\u00a0ms`);
export const shortHash = (hash: string) => `${hash.slice(0, 8)}…${hash.slice(-4)}`;
export const shortId = (id: string) => id.slice(0, 8);
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/**
 * React already escapes markup. This also spells out invisible characters, so text that an attacker
 * controls, such as a user agent, cannot reorder or hide part of a line in the log.
 */
export const visible = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === "\n" ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`));

export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const browser = [["Edg/", "Edge"], ["OPR/", "Opera"], ["Firefox/", "Firefox"], ["Chrome/", "Chrome"], ["Safari/", "Safari"]]
    .find(([mark]) => userAgent.includes(mark!))?.[1];
  const system = [["iPhone", "iPhone"], ["iPad", "iPad"], ["Android", "Android"], ["Mac OS X", "macOS"], ["Windows", "Windows"], ["Linux", "Linux"]]
    .find(([mark]) => userAgent.includes(mark!))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? visible(userAgent).slice(0, 40);
}

const ACTIONS: Record<string, string> = {
  "access.denied": "Access denied",
  "approvals.approved": "Request approved",
  "approvals.rejected": "Request rejected",
  "approvals.requested": "Approval requested",
  "audit.anchored": "Audit log anchored",
  "audit.anchor_failed": "Anchor check failed",
  "audit.chain_broken": "Chain check failed",
  "audit.chain_verified": "Chain verified",
  "audit.exported": "Audit log exported",
  "auth.avatar_removed": "Profile photo removed",
  "auth.avatar_updated": "Profile photo changed",
  "auth.biometric_enrolled": "Biometric device saved",
  "auth.biometric_removed": "Biometric device removed",
  "auth.biometric_clone_suspected": "Cloned biometric key blocked",
  "auth.biometric_verified": "Biometric check passed",
  "auth.recovery_code_failed": "Recovery code failed",
  "auth.recovery_code_used": "Emergency recovery code used",
  "auth.recovery_codes_generated": "Recovery codes created",
  "auth.email_verified": "Email confirmed",
  "auth.logged_out": "Signed out",
  "auth.login_failed": "Sign-in failed",
  "auth.login_locked": "Sign-in locked",
  "auth.login_succeeded": "Signed in",
  "auth.organization_switched": "Switched company",
  "auth.password_change_failed": "Password change failed",
  "auth.password_changed": "Password changed",
  "auth.password_reset": "Password reset",
  "auth.password_reset_requested": "Password reset requested",
  "auth.refresh_token_reused": "Stolen session blocked",
  "auth.registered": "Account created",
  "auth.session_ended": "Device signed out",
  "auth.step_up_failed": "Password check failed",
  "auth.step_up_succeeded": "Password check passed",
  "auth.token_refreshed": "Session renewed",
  "desk.clocked_in": "Clocked in",
  "desk.clocked_out": "Clocked out",
  "identity.avatar_removed": "Corporate photo removed",
  "identity.avatar_updated": "Corporate photo changed",
  "identity.name_updated": "Corporate name changed",
  "jit.approved": "Temporary access granted",
  "jit.expired": "Temporary access ran out",
  "jit.rejected": "Temporary access refused",
  "jit.requested": "Temporary access requested",
  "jit.revoked": "Temporary access revoked",
  "members.biometrics_reset": "Member biometrics reset",
  "members.invite_cancelled": "Invitation cancelled",
  "members.invited": "Person invited",
  "members.joined": "Person joined",
  "members.offboarded": "Person offboarded",
  "members.placed": "Placement changed",
  "members.reactivated": "Member reactivated",
  "members.removed": "Member removed",
  "members.roles_changed": "Role changed",
  "members.suspended": "Member suspended",
  "org.closed": "Company closed",
  "org.created": "Company created",
  "org.ownership_transferred": "Ownership transferred",
  "org.updated": "Company renamed",
  "policy.breach_simulated": "Breach rehearsed",
  "policy.exception_approved": "Policy exception approved",
  "policy.exception_requested": "Policy exception requested",
  "records.created": "Department record added",
  "records.updated": "Department record changed",
  "soc.incident_updated": "Incident moved on",
  "work.created": "Work item added",
  "work.updated": "Work item changed",
};
export const ACTION_NAMES = Object.keys(ACTIONS);
export const actionLabel = (action: string) => ACTIONS[action] ?? action;

/** Warnings, refusals, failed sign-ins and tampering: everything that a watchman would look up for. */
export const isAlert = (event: AuditEvent) => event.severity !== "info" || event.outcome !== "success";
/** The part of them that went wrong. A changed role is an alert, but no error. */
export const isError = (event: AuditEvent) => event.severity === "critical" || event.outcome !== "success";

export type Category = "all" | "alerts" | "roles";
export const CATEGORIES: { id: Category; label: string; test: (event: AuditEvent) => boolean }[] = [
  { id: "all", label: "All Activity", test: () => true },
  { id: "alerts", label: "Errors & Alerts", test: isAlert },
  { id: "roles", label: "Role Changes", test: (e) => /^(members|org)\./.test(e.action) },
];
