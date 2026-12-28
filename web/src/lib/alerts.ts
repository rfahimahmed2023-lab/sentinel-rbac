import type { AuditEvent, Permission } from "../api/types";
import { actionLabel } from "./format";

/** What someone was refused, as the end of "Dev Raman tried to …". */
const ATTEMPT: Record<Permission, string> = {
  "org.read": "open the company", "org.manage": "change the company", "members.read": "see the members", "members.invite": "invite a person",
  "members.update": "suspend or reactivate a member", "members.remove": "remove a member", "roles.read": "read the roles", "roles.manage": "change what a role allows",
  "roles.assign": "change someone’s role", "audit.read": "read the audit log", "audit.export": "export the audit log",
};
const REFUSED: Record<string, string> = {
  step_up_required: "tried a protected action without confirming the password",
  biometric_required: "tried a protected action without device biometric verification",
  target_not_below_actor: "tried to change someone of equal or higher rank",
  role_not_below_actor: "tried to hand out a role of equal or higher rank",
  not_an_owner: "tried to transfer the ownership without holding it",
  last_owner: "tried to take away the last Owner",
  wrong_company: "tried to reach another company",
  switch_refused: "tried to switch to a company they are not in",
  "department.cross_department": "reached for another department’s records",
  "records.grant_is_read_only": "tried to write with access that only reads",
  "records.requires_dept_admin": "tried to write a department record without being its Department Admin",
  "approval.self_approval": "tried to decide their own request",
  "approval.over_admin_limit": "tried to approve an expense above the Admin limit",
  "placement.self_promotion": "tried to change their own placement",
  "placement.leadership_only": "tried to bring someone into Leadership",
  "identity.not_authorized": "tried to change a corporate name or photo",
  "identity.leadership_only": "tried to change the name or photo of someone in Leadership",
  "session.offboarded_replay": "used a session again after being offboarded",
  "session.stale_token_version": "used a revoked session",
  "soc.own_incident": "tried to work on an incident they caused",
  "step_up.required": "tried a protected action without confirming the password",
  invitation_for_someone_else: "tried to use someone else’s invitation",
};
const DID: Record<string, string> = {
  "auth.login_failed": "had a failed sign-in", "auth.login_locked": "was locked out after too many wrong passwords", "auth.step_up_failed": "entered a wrong password at a password check",
  "auth.password_change_failed": "entered a wrong password while changing it", "auth.password_changed": "changed the password", "auth.password_reset": "reset the password",
  "auth.refresh_token_reused": "had a session ended, because its cookie was used twice", "audit.exported": "exported the audit log",
  "audit.chain_broken": "ran a check that found tampering", "audit.anchor_failed": "could not confirm the external anchor",
  "members.roles_changed": "changed a member’s role", "members.suspended": "suspended a member", "members.reactivated": "reactivated a member", "members.removed": "removed a member",
  "auth.biometric_clone_suspected": "triggered a cloned biometric key block",
  "auth.recovery_code_used": "used an emergency single-use recovery code",
  "auth.recovery_code_failed": "entered an invalid recovery code",
  "auth.recovery_codes_generated": "generated new emergency recovery codes",
  "members.biometrics_reset": "reset a member’s saved biometrics",
  "org.closed": "closed the company",
  "members.offboarded": "offboarded a person", "members.placed": "changed someone’s department or tier",
  "identity.name_updated": "changed a person’s corporate name", "identity.avatar_updated": "changed a person’s corporate photo", "identity.avatar_removed": "removed a person’s corporate photo",
  "jit.approved": "granted temporary access", "jit.revoked": "revoked temporary access", "soc.incident_updated": "moved an incident on",
  "policy.exception_requested": "asked for a policy exception", "policy.exception_approved": "approved a policy exception",
  "org.ownership_transferred": "transferred the ownership",
};

/** Looks up only what the table itself holds, and not words such as "constructor". */
const find = (table: Record<string, string>, key: unknown) => (Object.hasOwn(table, String(key)) ? table[String(key)] : undefined);

/** Short plain-English title for what was attempted, safe for tables and cards. */
export function eventActionTitle(event: Pick<AuditEvent, "action" | "changes">): string {
  if (event.action === "access.denied") {
    const { permission, reason } = event.changes;
    const attempt = find(ATTEMPT, permission);
    if (attempt) return `Tried to ${attempt}`;
    const refused = find(REFUSED, reason);
    if (refused) return refused.charAt(0).toUpperCase() + refused.slice(1);
    return "Access denied";
  }
  return actionLabel(event.action);
}

/** One alert as a sentence. Only words from this file are used, and never text from the log itself. */
export function alertText(event: AuditEvent, person: string): string {
  if (event.action === "access.denied") {
    const { permission, reason } = event.changes;
    const attempt = find(ATTEMPT, permission);
    const tried = attempt ? `tried to ${attempt}` : find(REFUSED, reason) ?? "tried something the server does not allow";
    return `${person} ${tried}. The server refused.`;
  }
  const did = find(DID, event.action);
  return did ? `${person} ${did}.` : `${actionLabel(event.action)}: ${person}.`;
}
