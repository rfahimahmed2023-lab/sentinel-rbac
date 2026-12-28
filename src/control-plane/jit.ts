/**
 * Just-in-time access: a person asks to read another department for a while, and that department decides. The grant itself
 * is a row that app.jit_departments() reads at every request, so approving, revoking and running out all work at once.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { AppError } from "../auth/errors.js";
import { limitRate } from "../auth/throttle.js";
import type { Database } from "../db/client.js";
import { department, jitAccessRequests as jit, requestStatus } from "../db/schema/index.js";
import { body, isUuid, longText, pageLimit, query } from "../http/input.js";
import { person } from "./people.js";
import type { PolicyRoute } from "./pep-proxy.js";

const end = sql`${jit.decidedAt} + make_interval(mins => ${jit.durationMinutes})`;
/** A grant that ran out is over, also before the sweep has written that down. */
const status = sql<(typeof requestStatus.enumValues)[number]>`case when ${jit.status} = 'approved' and ${end} <= now() then 'expired' else ${jit.status}::text end`;

const columns = {
  id: jit.id, status, targetDepartment: jit.targetDepartment, reason: jit.reason, durationMinutes: jit.durationMinutes,
  requester: person(jit.requesterMembershipId), approver: person(jit.approverMembershipId),
  createdAt: jit.createdAt, decidedAt: jit.decidedAt, revokedAt: jit.revokedAt,
  expiresAt: sql<Date | null>`case when ${jit.status} in ('pending', 'rejected') then null else ${end} end`.mapWith(jit.decidedAt),
};

const schemas = {
  list: z.strictObject({ limit: pageLimit, status: z.enum(requestStatus.enumValues).optional() }),
  request: z.strictObject({
    targetDepartment: z.enum(department.enumValues), reason: longText.min(10), durationMinutes: z.number().int().min(15).max(2880),
  }),
  decide: z.strictObject({ decision: z.enum(["approve", "reject"]) }),
};

export function jitRoutes(db: Database): PolicyRoute[] {
  const byId = {
    target: ({ id }) => (isUuid(id) ? null : undefined),
    facts: async (tx, _c, { id }) => {
      const [request] = await tx.select({ targetDepartment: jit.targetDepartment, requesterMembershipId: jit.requesterMembershipId })
        .from(jit).where(eq(jit.id, id!));
      return request;
    },
  } satisfies Pick<PolicyRoute, "target" | "facts">;

  return [
    { method: "GET", path: "/api/v2/jit/requests", action: "workspace.use",
      handle: async (c) => {
        const filters = query(c, schemas.list);
        const { claims, run } = c.var.admission;
        return c.json({ requests: await run((tx) => tx.select(columns).from(jit)
          .where(and(eq(jit.organizationId, claims.organizationId), filters.status && eq(status, filters.status)))
          .orderBy(desc(jit.createdAt)).limit(filters.limit)) });
      } },

    { method: "POST", path: "/api/v2/jit/requests", action: "workspace.use",
      handle: async (c) => {
        const input = await body(c, schemas.request);
        const { claims, run, log } = c.var.admission;
        await limitRate(db, `jit-request:${claims.userId}`, 20, 60 * 60);
        return c.json(await run(async (tx, me) => {
          if (me.workspaceTier === "leadership" || me.department === input.targetDepartment) {
            throw new AppError(409, "access_not_needed", "You can already read this department.");
          }
          const [waiting] = await tx.select({ id: jit.id }).from(jit).where(and(
            eq(jit.requesterMembershipId, me.id), eq(jit.targetDepartment, input.targetDepartment), inArray(status, ["pending", "approved"]))).limit(1);
          if (waiting) throw new AppError(409, "already_requested", "You already have an open request or grant for this department.");
          const [created] = await tx.insert(jit).values({ organizationId: claims.organizationId, requesterMembershipId: me.id, ...input }).returning(columns);
          await log(tx, {
            action: "jit.requested", targetType: "jit_access_request", targetId: created!.id,
            changes: { target_department: input.targetDepartment, duration_minutes: input.durationMinutes, reason: input.reason },
          });
          return created!;
        }), 201);
      } },

    { method: "POST", path: "/api/v2/jit/requests/:id/decide", action: "jit.decide", ...byId,
      handle: async (c) => {
        const { decision } = await body(c, schemas.decide);
        const { run, log } = c.var.admission;
        return c.json(await run(async (tx, me) => {
          const approved = decision === "approve";
          const [decided] = await tx.update(jit)
            .set({ status: approved ? "approved" : "rejected", approverMembershipId: me.id, decidedAt: sql`now()` })
            .where(and(eq(jit.id, c.req.param("id")!), eq(jit.status, "pending"))).returning(columns);
          if (!decided) throw new AppError(409, "already_decided", "This request has already been decided.");
          await log(tx, {
            action: approved ? "jit.approved" : "jit.rejected", severity: approved ? "warning" : "info",
            targetType: "jit_access_request", targetId: decided.id,
            changes: { requester: decided.requester?.membershipId, target_department: decided.targetDepartment, duration_minutes: decided.durationMinutes },
          });
          return decided;
        }));
      } },

    { method: "POST", path: "/api/v2/jit/requests/:id/revoke", action: "jit.revoke", ...byId,
      handle: async (c) => {
        const { run, log } = c.var.admission;
        return c.json(await run(async (tx) => {
          const [revoked] = await tx.update(jit).set({ status: "revoked", revokedAt: sql`now()` })
            .where(and(eq(jit.id, c.req.param("id")!), eq(status, "approved"))).returning(columns);
          if (!revoked) throw new AppError(409, "not_active", "There is no active grant to revoke.");
          await log(tx, {
            action: "jit.revoked", severity: "warning", targetType: "jit_access_request", targetId: revoked.id,
            changes: { requester: revoked.requester?.membershipId, target_department: revoked.targetDepartment },
          });
          return revoked;
        }));
      } },
  ];
}
