/** What the API answers. Mirrors src/http in the backend. */

export const PERMISSIONS = [
  "org.read", "org.manage", "members.read", "members.invite", "members.update", "members.remove",
  "roles.read", "roles.manage", "roles.assign", "audit.read", "audit.export",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type SystemRole = "owner" | "admin" | "auditor" | "member";
export type Severity = "info" | "warning" | "critical";

/** `demo` marks one of the shared accounts of the public demo, for which the server refuses every change. */
export interface TokenResponse { accessToken: string; expiresIn: number; organizationId: string | null; demo?: true }
export interface Company { id: string; name: string; slug: string }
export interface Me { user: { id: string; email: string; name: string; avatarUrl: string | null }; organizations: Company[]; activeOrganizationId: string | null }
export interface Role { id: string; name: string; description: string | null; systemRole: SystemRole | null; permissions: Permission[] }
export interface Member {
  id: string; userId: string; name: string; email: string; avatarUrl: string | null; status: "active" | "suspended"; joinedAt: string;
  roles: { id: string; name: string }[];
}
export interface Invitation { id: string; email: string; roleId: string; invitedBy: string | null; createdAt: string; expiresAt: string }
export interface Session { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean }

export interface AuditEvent {
  sequence: number; id: string; createdAt: string; severity: Severity; action: string;
  outcome: "success" | "denied" | "failure"; actorType: "user" | "system" | "anonymous"; actorId: string | null;
  sessionId: string | null; targetType: string | null; targetId: string | null; changes: Record<string, unknown>;
  ip: string | null; userAgent: string | null; requestId: string | null; previousHash: string; hash: string;
}
export interface AuditFilters {
  action?: string | undefined; actorId?: string | undefined; severity?: Severity | undefined;
  from?: string | undefined; to?: string | undefined;
}

export type AnchorReport =
  | { status: "matched" | "mismatch"; sequence: number; anchoredAt: string }
  | { status: "none" | "unavailable" | "untrusted" };
export type BrokenReason = "content_changed" | "event_missing" | "unexpected_event" | "anchor_mismatch" | "anchor_untrusted";
export type Verification =
  | { valid: true; verifiedCount: number; headHash: string; anchor: AnchorReport }
  | {
      valid: false; brokenAtSequence: number | null; reason: BrokenReason;
      expectedHash: string | null; actualHash: string | null; anchor: AnchorReport;
    };
