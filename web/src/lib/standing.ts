import type { Approval, Colleague, Department, Incident, JitRequest, Permission, WorkspaceTier } from "../api/types";

export const DEPARTMENT: Record<Department, string> = { engineering: "Engineering", hr: "HR", finance: "Finance", it: "IT", executive: "Executive" };
export const TIER: Record<WorkspaceTier, string> = { member: "Member", admin: "Admin", dept_admin: "Department Admin", leadership: "Leadership" };
/** An Admin may approve expenses up to this amount. Above it, the Department Admin or Leadership decides. */
export const ADMIN_LIMIT_CENTS = 50_000;

/**
 * What the policy decision point (src/control-plane/pdp.ts) would answer, copied so that the page offers nothing that would be
 * refused: there, an honest click on the wrong button is a security incident. The server decides. This only saves people from it.
 */
export function standingOf(me: Colleague, permissions: ReadonlySet<Permission>) {
  const { department, workspaceTier: tier } = me;
  const leadership = tier === "leadership";
  const heads = (of: Department) => tier === "dept_admin" && department === of;
  return {
    me, leadership,
    reads: (of: Department) => leadership || department === of,
    writes: (of: Department) => leadership || heads(of),
    /** Places and offboards people, and governs their names and photos. */
    people: leadership || heads("hr"),
    /** Works on incidents, and sees the posture. */
    responder: leadership || heads("it") || (permissions.has("audit.read") && !permissions.has("members.invite")),
    /** Sees the decisions of the proxy, at least those about the own department. */
    decisions: leadership || tier === "dept_admin",
    decidesApprovals: tier !== "member",
    decides(request: Pick<Approval, "requester" | "department" | "amountCents">): "yes" | "own" | "limit" | "no" {
      if (request.requester.membershipId === me.membershipId) return "own";
      if (leadership || heads(request.department)) return "yes";
      if (tier !== "admin" || department !== request.department) return "no";
      return (request.amountCents ?? 0) > ADMIN_LIMIT_CENTS ? "limit" : "yes";
    },
    decidesJit: (request: JitRequest) => request.requester.membershipId !== me.membershipId && (leadership || heads(request.targetDepartment)),
    revokesJit: (request: JitRequest) => leadership || heads("hr") || heads(request.targetDepartment),
    /** Nobody works on an incident they caused. Trying opens another one, so the page must not offer it. */
    caused: (incident: Incident) => incident.policyDecision.actorUserId === me.userId,
  };
}
export type Standing = ReturnType<typeof standingOf>;
