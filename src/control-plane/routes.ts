/** The endpoints of the v2 control plane. Every one passes pep-proxy.ts first. */
import { and, desc, eq, not } from "drizzle-orm";
import { z } from "zod";
import type { AuthService } from "../auth/service.js";
import { limitRateByPerson } from "../auth/throttle.js";
import type { Database } from "../db/client.js";
import { department, departmentRecords, policyDecisions } from "../db/schema/index.js";
import { body, query } from "../http/input.js";
import { createOffboarding } from "./offboard.js";
import { type Department, evaluate, type LiveMembership, type PolicyInput } from "./pdp.js";
import { createPepProxy, microsecondsSince, type PolicyRoute, recordRefusal } from "./pep-proxy.js";

const DECISIONS = "/api/v2/control-plane/decisions";
const limit = z.coerce.number().int().min(1).max(100).default(50);
const uuid = (value: string | undefined) => z.uuid().safeParse(value).success;

/**
 * The three attacks of the breach sandbox. Each takes the caller's own live membership and changes the one thing that
 * makes it an attack, so the real decision point refuses it, and no request can choose whom it accuses.
 */
const SCENARIOS = {
  cross_department_read: (me: LiveMembership) => {
    const targetDepartment: Department = me.department === "hr" ? "finance" : "hr";
    return { membership: { ...me, workspaceTier: "member" }, targetDepartment, action: "records.read" };
  },
  offboarded_token_replay: (me: LiveMembership) => ({
    membership: { ...me, status: "suspended", offboardedAt: new Date(), tokenVersion: me.tokenVersion + 1 },
    liveSessionValid: false, targetDepartment: me.department, action: "records.read",
  }),
  self_approval: (me: LiveMembership) => ({ requesterMembershipId: me.id, targetDepartment: me.department, action: "request.decide" }),
} satisfies Record<string, (me: LiveMembership) => Partial<PolicyInput>>;
const scenario = z.enum(Object.keys(SCENARIOS) as [keyof typeof SCENARIOS]);

export type ControlPlane = ReturnType<typeof createControlPlane>;

export function createControlPlane({ db, auth }: { db: Database; auth: AuthService }) {
  const offboard = createOffboarding({ db });

  const routes: PolicyRoute[] = [
    { method: "GET", path: DECISIONS, action: "decisions.read", target: () => null,
      handle: async (c) => {
        const { claims, run } = c.var.admission;
        const page = query(c, z.strictObject({ limit }));
        await limitRateByPerson(db, "decisions-read", claims, 120, 60);
        return c.json({ decisions: await run((tx) => tx.select({
          id: policyDecisions.id, decision: policyDecisions.decision, ruleId: policyDecisions.ruleId, severity: policyDecisions.severity,
          actorUserId: policyDecisions.actorUserId, actorDepartment: policyDecisions.actorDepartment,
          targetDepartment: policyDecisions.targetDepartment, resourcePath: policyDecisions.resourcePath,
          latencyUs: policyDecisions.latencyUs, reason: policyDecisions.reason, simulated: policyDecisions.simulated,
          createdAt: policyDecisions.createdAt,
        }).from(policyDecisions)
          .where(and(
            eq(policyDecisions.organizationId, claims.organizationId),
            // A screen that polls this feed would otherwise fill it with its own requests.
            not(and(eq(policyDecisions.resourcePath, DECISIONS), eq(policyDecisions.decision, "ALLOW"))!),
          ))
          .orderBy(desc(policyDecisions.createdAt)).limit(page.limit)) });
      } },

    { method: "POST", path: "/api/v2/control-plane/simulate", action: "breach.simulate", target: () => null, demo: true,
      handle: async (c) => {
        const { claims, membership } = c.var.admission;
        const { scenario: name } = await body(c, z.strictObject({ scenario }));
        await limitRateByPerson(db, "simulate", claims, 30, 10 * 60);
        const attack: Partial<PolicyInput> & Pick<PolicyInput, "targetDepartment" | "action"> = SCENARIOS[name](membership) as never;
        const start = performance.now();
        const result = evaluate({
          actor: { userId: claims.userId, tokenVersion: claims.tokenVersion! }, membership, liveSessionValid: true,
          activeJitGrant: false, hasRecentStepUp: false, ...attack,
        });
        const ruling = {
          result, actorDepartment: membership.department, targetDepartment: attack.targetDepartment,
          resourcePath: `simulation:${name}`, latencyUs: microsecondsSince(start),
        };
        const { decisionId, auditEventId } = await db.transaction((tx) => recordRefusal(
          tx, claims, c.var.info, ruling, { action: "policy.breach_simulated", severity: "info", changes: { scenario: name } }, true));
        return c.json({
          scenario: name, simulated: true, ...result, targetDepartment: ruling.targetDepartment, latencyUs: ruling.latencyUs, decisionId, auditEventId,
        });
      } },

    { method: "GET", path: "/api/v2/departments/:department/records", action: "records.read",
      target: (params) => z.enum(department.enumValues).safeParse(params.department).data,
      handle: async (c) => {
        const page = query(c, z.strictObject({ limit }));
        const of = c.req.param("department") as Department;
        return c.json({ records: await c.var.admission.run((tx) => tx.select({
          id: departmentRecords.id, department: departmentRecords.department, title: departmentRecords.title, data: departmentRecords.data,
          createdAt: departmentRecords.createdAt, updatedAt: departmentRecords.updatedAt,
        }).from(departmentRecords)
          .where(and(eq(departmentRecords.organizationId, c.var.admission.claims.organizationId), eq(departmentRecords.department, of)))
          .orderBy(desc(departmentRecords.createdAt)).limit(page.limit)) });
      } },

    { method: "POST", path: "/api/v2/ems/hr/offboard/:membershipId", action: "hr.offboard",
      target: ({ membershipId }) => (uuid(membershipId) ? "hr" : undefined),
      handle: async (c) => c.json(await offboard(c.var.admission.claims, c.req.param("membershipId")!, c.var.info)) },
  ];

  return { routes, proxy: createPepProxy({ db, auth, routes }) };
}
