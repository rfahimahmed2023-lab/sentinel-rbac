/** The operating plane: what people do in the workspace every day. Every route passes src/control-plane/pep-proxy.ts first. */
import { and, asc, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import { AppError, forbidden, hidden } from "../auth/errors.js";
import { type Department, isPeopleAuthority } from "../control-plane/pdp.js";
import { enter, newestEvent, type PolicyRoute } from "../control-plane/pep-proxy.js";
import { person } from "../control-plane/people.js";
import type { Transaction } from "../db/client.js";
import {
  approvalKind, approvalRequests as approvals, department, departmentRecords as records, deskSessions as desk, memberships,
  policyExceptions as exceptions, requestStatus, users, workItems as work, workItemStatus, workspaceTier,
} from "../db/schema/index.js";
import type { AppEnv } from "../http/app.js";
import { body, isUuid, longText, moment, notEmpty, pageLimit, query, shortText } from "../http/input.js";
import { corporateName, findMember } from "../orgs/access.js";
import { lockCompany } from "../orgs/service.js";

const departments = z.enum(department.enumValues);
const decision = z.strictObject({ decision: z.enum(["approve", "reject"]) });
const nothing = { message: "Change at least one field" };
const dueAt = moment.nullable().optional();

/** Flat on purpose: a line of a record, not a document inside one. */
const recordData = z.record(shortText, z.union([z.literal(""), longText, z.number(), z.boolean(), z.null()]));

const schemas = {
  members: z.strictObject({ limit: pageLimit, after: z.uuid().optional() }),
  placement: z.strictObject({ department: departments, workspaceTier: z.enum(workspaceTier.enumValues) }),
  workList: z.strictObject({
    limit: pageLimit, status: z.enum(workItemStatus.enumValues).optional(), department: departments.optional(), scope: z.enum(["personal", "team"]).optional(),
  }),
  newWork: z.strictObject({
    scope: z.enum(["personal", "team"]).default("team"), title: shortText, description: longText.optional(), dueAt,
    department: departments.optional(), assigneeMembershipId: z.uuid().nullable().optional(),
  }).refine(({ scope, department: of, assigneeMembershipId }) => scope === "team" || (of === undefined && assigneeMembershipId === undefined),
    { path: ["scope"], message: "Personal work has no department and no other assignee" }),
  workChange: z.strictObject({
    title: shortText.optional(), description: z.union([z.literal(""), longText]).optional(), status: z.enum(workItemStatus.enumValues).optional(),
    assigneeMembershipId: z.uuid().nullable().optional(), dueAt,
  }).refine(notEmpty, nothing),
  approvalList: z.strictObject({
    limit: pageLimit, status: z.enum(requestStatus.enumValues).optional(), kind: z.enum(approvalKind.enumValues).optional(),
  }),
  approval: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("timecard"),
      details: z.strictObject({ periodStart: z.iso.date(), periodEnd: z.iso.date(), hours: z.number().min(0).max(168), note: longText.optional() })
        .refine(({ periodStart, periodEnd }) => periodStart <= periodEnd, { path: ["periodEnd"], message: "Must not be before periodStart" }),
    }),
    z.strictObject({
      kind: z.literal("expense"), amountCents: z.number().int().min(1).max(100_000_000),
      details: z.strictObject({ purpose: longText }),
    }),
    z.strictObject({ kind: z.literal("project_access"), details: z.strictObject({ project: shortText, reason: longText }) }),
  ]),
  recordList: z.strictObject({ limit: pageLimit }),
  record: z.strictObject({ title: shortText, data: recordData.default({}) }),
  recordChange: z.strictObject({ title: shortText.optional(), data: recordData.optional() }).refine(notEmpty, nothing),
  exceptionList: z.strictObject({ limit: pageLimit, status: z.enum(requestStatus.enumValues).optional() }),
  exception: z.strictObject({
    ruleId: z.string().max(100).regex(/^[a-z_]+([.][a-z_]+)+$/, "Use a rule id such as department.cross_department"),
    targetDepartment: departments.nullable().default(null), justification: longText.min(10),
    expiresAt: moment.refine((date) => date > new Date(), "Must be in the future"),
  }),
};

const columns = {
  desk: { id: desk.id, clockedInAt: desk.clockedInAt, clockedOutAt: desk.clockedOutAt },
  work: {
    id: work.id, scope: work.scope, department: work.department, title: work.title, description: work.description, status: work.status,
    assignee: person(work.assigneeMembershipId), createdBy: person(work.createdByMembershipId),
    dueAt: work.dueAt, createdAt: work.createdAt, updatedAt: work.updatedAt,
  },
  approval: {
    id: approvals.id, kind: approvals.kind, department: approvals.department, status: approvals.status, amountCents: approvals.amountCents,
    details: approvals.details, requester: person(approvals.requesterMembershipId), approver: person(approvals.approverMembershipId),
    createdAt: approvals.createdAt, decidedAt: approvals.decidedAt,
  },
  record: {
    id: records.id, department: records.department, title: records.title, data: records.data,
    createdBy: person(records.createdByMembershipId), createdAt: records.createdAt, updatedAt: records.updatedAt,
  },
  exception: {
    id: exceptions.id, ruleId: exceptions.ruleId, targetDepartment: exceptions.targetDepartment, justification: exceptions.justification,
    status: exceptions.status, requester: person(exceptions.requesterMembershipId), approver: person(exceptions.approverMembershipId),
    expiresAt: exceptions.expiresAt, createdAt: exceptions.createdAt, decidedAt: exceptions.decidedAt,
    auditEventId: exceptions.auditEventId, policyDecisionId: exceptions.policyDecisionId,
  },
};

const byId = ({ id }: Record<string, string>) => (isUuid(id) ? null : undefined);
/** In the spelling of the database, so that comparing it as text is safe. */
const id = (c: Context) => c.req.param("id")!.toLowerCase();

/** One field of the body for the decision point, unchecked. The handler validates the same bytes afterwards. */
async function peek(c: Context, field: string): Promise<unknown> {
  const input: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof AppError) throw error; // The body is too large.
  });
  return input !== null && typeof input === "object" ? (input as Record<string, unknown>)[field] : undefined;
}

/** Work goes to someone who can see it: an active member of the item's department. */
async function requireAssignee(tx: Transaction, membershipId: string | null | undefined, of: Department) {
  if (!membershipId) return;
  const [found] = await tx.select({ id: memberships.id }).from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.department, of), eq(memberships.status, "active")));
  if (!found) throw new AppError(400, "invalid_assignee", "Choose an active member of the department.");
}

const base = "/api/v2/ems";
const siloed = ({ department: name }: Record<string, string>) => departments.safeParse(name).data;

export const emsRoutes = (): PolicyRoute[] => [
  // ---------------------------------------------------------------- People

  { method: "GET", path: `${base}/members`, action: "workspace.use",
    handle: async (c) => {
      const { limit, after } = query(c, schemas.members);
      const { claims, run } = c.var.admission;
      const rows = await run((tx) => tx.select({
        membershipId: memberships.id, userId: users.id, name: corporateName, email: users.email, department: memberships.department,
        workspaceTier: memberships.workspaceTier, status: memberships.status, offboardedAt: memberships.offboardedAt,
        isMe: sql<boolean>`${memberships.userId} = ${claims.userId}`,
      }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.organizationId, claims.organizationId), after ? gt(memberships.id, after) : undefined))
        .orderBy(asc(memberships.id)).limit(limit + 1));
      const members = rows.slice(0, limit);
      return c.json({ members, next: rows.length > limit ? members.at(-1)!.membershipId : null });
    } },

  { method: "PATCH", path: `${base}/members/:membershipId/placement`, action: "placement.set",
    target: ({ membershipId }) => (isUuid(membershipId) ? "hr" : undefined),
    facts: async (_tx, c, { membershipId }) => ({ subjectMembershipId: membershipId!.toLowerCase(), intoLeadership: (await peek(c, "workspaceTier")) === "leadership" }),
    handle: async (c) => {
      const to = await body(c, schemas.placement);
      const { claims, run, log } = c.var.admission;
      const membershipId = c.req.param("membershipId")!.toLowerCase();
      return c.json(await run(async (tx) => {
        const about = { targetType: "membership", targetId: membershipId };
        // Placements, offboardings and the console's changes take turns. Then the actor again, as they are now.
        await lockCompany(tx, claims.organizationId);
        const actor = await enter(tx, claims);
        const target = await findMember(tx, { membershipId });
        if (!target) throw hidden({ reason: "unknown_member", ...about });
        if (target.offboarded) throw new AppError(409, "already_offboarded", "This person has been offboarded.");
        const mine = eq(memberships.id, membershipId);
        const [from] = await tx.select({ department: memberships.department, workspaceTier: memberships.workspaceTier }).from(memberships).where(mine);
        if (!isPeopleAuthority(actor)) throw forbidden({ reason: "placement.not_authorized", ...about });
        if (actor.workspaceTier !== "leadership" && (from!.workspaceTier === "leadership" || to.workspaceTier === "leadership" || target.isOwner)) {
          throw forbidden({ reason: "target_not_below_actor", ...about });
        }
        await tx.update(memberships).set(to).where(mine);
        await log(tx, {
          action: "members.placed", severity: "warning", ...about, changes: {
            user_id: target.userId, department: { from: from!.department, to: to.department },
            workspace_tier: { from: from!.workspaceTier, to: to.workspaceTier },
          },
        });
        return { membershipId, ...to };
      }));
    } },

  // ---------------------------------------------------------------- The desk

  { method: "GET", path: `${base}/desk/status`, action: "workspace.use",
    handle: async (c) => {
      query(c, z.strictObject({}));
      return c.json(await c.var.admission.run(async (tx, me) => {
        const [current] = await tx.select(columns.desk).from(desk).where(and(eq(desk.membershipId, me.id), isNull(desk.clockedOutAt)));
        const recent = await tx.select(columns.desk).from(desk).where(and(eq(desk.membershipId, me.id), isNotNull(desk.clockedOutAt)))
          .orderBy(desc(desk.clockedInAt)).limit(7);
        return { clockedIn: current !== undefined, current: current ?? null, recent };
      }));
    } },

  { method: "POST", path: `${base}/desk/clock-in`, action: "workspace.use",
    handle: async (c) => {
      const { claims, run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const [opened] = await tx.insert(desk).values({ organizationId: claims.organizationId, membershipId: me.id, sessionId: claims.sessionId })
          .onConflictDoNothing().returning(columns.desk);
        if (!opened) throw new AppError(409, "already_clocked_in", "You are already clocked in.");
        await log(tx, { action: "desk.clocked_in", targetType: "desk_session", targetId: opened.id });
        return opened;
      }), 201);
    } },

  { method: "POST", path: `${base}/desk/clock-out`, action: "workspace.use",
    handle: async (c) => {
      const { run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const [closed] = await tx.update(desk).set({ clockedOutAt: sql`now()` })
          .where(and(eq(desk.membershipId, me.id), isNull(desk.clockedOutAt))).returning(columns.desk);
        if (!closed) throw new AppError(409, "not_clocked_in", "You are not clocked in.");
        await log(tx, { action: "desk.clocked_out", targetType: "desk_session", targetId: closed.id });
        return closed;
      }));
    } },

  // ---------------------------------------------------------------- Work items

  { method: "GET", path: `${base}/work-items`, action: "workspace.use",
    handle: async (c) => {
      const { limit, status, department: of, scope } = query(c, schemas.workList);
      const { claims, run } = c.var.admission;
      return c.json({ workItems: await run((tx) => tx.select(columns.work).from(work).where(and(
        eq(work.organizationId, claims.organizationId), status && eq(work.status, status), of && eq(work.department, of), scope && eq(work.scope, scope),
      )).orderBy(desc(work.createdAt)).limit(limit)) });
    } },

  { method: "POST", path: `${base}/work-items`, action: "work.write",
    facts: async (_tx, c, _params, me) => ({
      targetDepartment: (await peek(c, "scope")) === "personal" ? null : departments.safeParse(await peek(c, "department")).data ?? me.department,
    }),
    handle: async (c) => {
      const input = await body(c, schemas.newWork);
      const { claims, run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const team = input.scope === "team";
        const of = (team && input.department) || me.department;
        const assigneeMembershipId = team ? input.assigneeMembershipId ?? null : me.id;
        if (team) await requireAssignee(tx, assigneeMembershipId, of);
        const [created] = await tx.insert(work).values({
          organizationId: claims.organizationId, scope: input.scope, department: of, title: input.title, description: input.description ?? "",
          dueAt: input.dueAt ?? null, assigneeMembershipId, createdByMembershipId: me.id,
        }).returning(columns.work);
        // The log is read by more people than the item, so it says that something happened and not what it is called.
        await log(tx, { action: "work.created", targetType: "work_item", targetId: created!.id, changes: { scope: input.scope, department: of } });
        return created!;
      }), 201);
    } },

  { method: "PATCH", path: `${base}/work-items/:id`, action: "work.write", target: byId,
    facts: async (tx, _c, params) => {
      const [item] = await tx.select({ scope: work.scope, department: work.department }).from(work).where(eq(work.id, params.id!));
      // Row security shows a personal item to nobody but its owner, wherever they have moved since.
      return item && { targetDepartment: item.scope === "personal" ? null : item.department };
    },
    handle: async (c) => {
      const { assigneeMembershipId, ...set } = await body(c, schemas.workChange);
      const { run, log } = c.var.admission;
      return c.json(await run(async (tx) => {
        const mine = eq(work.id, id(c));
        const [item] = await tx.select({ scope: work.scope, department: work.department }).from(work).where(mine);
        if (!item) throw hidden({ reason: "unknown_work_item", targetType: "work_item", targetId: id(c) });
        if (assigneeMembershipId !== undefined) {
          if (item.scope === "personal") throw new AppError(400, "invalid_assignee", "Personal work stays with the person.");
          await requireAssignee(tx, assigneeMembershipId, item.department);
        }
        const changes = { ...set, ...(assigneeMembershipId !== undefined && { assigneeMembershipId }) };
        const [updated] = await tx.update(work).set(changes).where(mine).returning(columns.work);
        await log(tx, { action: "work.updated", targetType: "work_item", targetId: id(c), changes: { fields: Object.keys(changes).sort() } });
        return updated!;
      }));
    } },

  // ---------------------------------------------------------------- Approvals

  { method: "GET", path: `${base}/approvals`, action: "workspace.use",
    handle: async (c) => {
      const { limit, status, kind } = query(c, schemas.approvalList);
      const { claims, run } = c.var.admission;
      return c.json({ approvals: await run((tx) => tx.select(columns.approval).from(approvals).where(and(
        eq(approvals.organizationId, claims.organizationId), status && eq(approvals.status, status), kind && eq(approvals.kind, kind),
      )).orderBy(desc(approvals.createdAt)).limit(limit)) });
    } },

  { method: "POST", path: `${base}/approvals`, action: "workspace.use",
    handle: async (c) => {
      const input = await body(c, schemas.approval);
      const { claims, run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const [created] = await tx.insert(approvals)
          .values({ organizationId: claims.organizationId, department: me.department, requesterMembershipId: me.id, ...input }).returning(columns.approval);
        await log(tx, { action: "approvals.requested", targetType: "approval_request", targetId: created!.id, changes: { kind: input.kind, department: me.department } });
        return created!;
      }), 201);
    } },

  { method: "POST", path: `${base}/approvals/:id/decide`, action: "request.decide", target: byId,
    facts: async (tx, _c, params) => {
      const [request] = await tx.select({ targetDepartment: approvals.department, requesterMembershipId: approvals.requesterMembershipId, amountCents: approvals.amountCents })
        .from(approvals).where(eq(approvals.id, params.id!));
      return request && { ...request, amountCents: request.amountCents ?? 0 };
    },
    handle: async (c) => {
      const approved = (await body(c, decision)).decision === "approve";
      const { run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const [decided] = await tx.update(approvals)
          .set({ status: approved ? "approved" : "rejected", approverMembershipId: me.id, decidedAt: sql`now()` })
          .where(and(eq(approvals.id, id(c)), eq(approvals.status, "pending"))).returning(columns.approval);
        if (!decided) throw new AppError(409, "already_decided", "This request has already been decided.");
        await log(tx, {
          action: approved ? "approvals.approved" : "approvals.rejected", targetType: "approval_request", targetId: decided.id,
          changes: { kind: decided.kind, department: decided.department, requester: decided.requester?.membershipId },
        });
        return decided;
      }));
    } },

  // ---------------------------------------------------------------- Department records

  { method: "GET", path: "/api/v2/departments/:department/records", action: "records.read", target: siloed,
    handle: async (c) => {
      const { limit } = query(c, schemas.recordList);
      const { claims, run } = c.var.admission;
      return c.json({ records: await run((tx) => tx.select(columns.record).from(records)
        .where(and(eq(records.organizationId, claims.organizationId), eq(records.department, c.req.param("department") as Department)))
        .orderBy(desc(records.createdAt)).limit(limit)) });
    } },

  { method: "POST", path: "/api/v2/departments/:department/records", action: "records.write", target: siloed,
    handle: async (c) => {
      const input = await body(c, schemas.record);
      const { claims, run, log } = c.var.admission;
      const of = c.req.param("department") as Department;
      return c.json(await run(async (tx, me) => {
        const [created] = await tx.insert(records)
          .values({ organizationId: claims.organizationId, department: of, createdByMembershipId: me.id, ...input }).returning(columns.record);
        await log(tx, { action: "records.created", targetType: "department_record", targetId: created!.id, changes: { department: of } });
        return created!;
      }), 201);
    } },

  { method: "PATCH", path: "/api/v2/departments/:department/records/:id", action: "records.write",
    target: (params) => (isUuid(params.id) ? siloed(params) : undefined),
    handle: async (c) => {
      const set = await body(c, schemas.recordChange);
      const { run, log } = c.var.admission;
      const of = c.req.param("department") as Department;
      return c.json(await run(async (tx) => {
        const [updated] = await tx.update(records).set(set).where(and(eq(records.id, id(c)), eq(records.department, of))).returning(columns.record);
        if (!updated) throw hidden({ reason: "unknown_record", targetType: "department_record", targetId: id(c) });
        await log(tx, { action: "records.updated", targetType: "department_record", targetId: id(c), changes: { department: of, fields: Object.keys(set).sort() } });
        return updated;
      }));
    } },

  // ---------------------------------------------------------------- Policy exceptions

  { method: "GET", path: `${base}/policy-exceptions`, action: "exception.manage",
    handle: async (c) => {
      const { limit, status } = query(c, schemas.exceptionList);
      const { claims, run } = c.var.admission;
      return c.json({ exceptions: await run((tx) => tx.select(columns.exception).from(exceptions)
        .where(and(eq(exceptions.organizationId, claims.organizationId), status && eq(exceptions.status, status)))
        .orderBy(desc(exceptions.createdAt)).limit(limit)) });
    } },

  { method: "POST", path: `${base}/policy-exceptions`, action: "exception.manage",
    handle: async (c) => {
      const input = await body(c, schemas.exception);
      const { claims, run, log } = c.var.admission;
      return c.json(await run(async (tx, me) => {
        const [created] = await tx.insert(exceptions)
          .values({ organizationId: claims.organizationId, requesterMembershipId: me.id, ...input }).returning(columns.exception);
        await log(tx, {
          action: "policy.exception_requested", severity: "warning", targetType: "policy_exception", targetId: created!.id,
          changes: { rule: input.ruleId, target_department: input.targetDepartment, justification: input.justification, expires_at: input.expiresAt },
        });
        return created!;
      }), 201);
    } },

  { method: "POST", path: `${base}/policy-exceptions/:id/approve`, action: "exception.approve", target: byId,
    facts: async (tx, _c, params, me) => {
      if (me.workspaceTier !== "leadership") return {}; // Row security would hide it. The rule has the better answer.
      const [exception] = await tx.select({ requesterMembershipId: exceptions.requesterMembershipId }).from(exceptions).where(eq(exceptions.id, params.id!));
      return exception;
    },
    handle: async (c) => {
      const { claims, decisionId, run, log } = c.var.admission;
      return c.json(await run(async (tx) => {
        const open = and(eq(exceptions.id, id(c)), eq(exceptions.status, "pending"), gt(exceptions.expiresAt, sql`now()`));
        const [pending] = await tx.select({ ruleId: exceptions.ruleId, requester: exceptions.requesterMembershipId }).from(exceptions).where(open).for("update");
        if (!pending) throw new AppError(409, "not_pending", "This exception has already been decided or has run out.");
        // The exception names its audit event, so that has to be written first. Logging clears the context.
        await log(tx, {
          action: "policy.exception_approved", severity: "critical", targetType: "policy_exception", targetId: id(c),
          changes: { rule: pending.ruleId, requester: pending.requester },
        });
        const { id: auditEventId } = await newestEvent(tx, claims.organizationId);
        const me = await enter(tx, claims);
        const [approved] = await tx.update(exceptions)
          .set({ status: "approved", approverMembershipId: me.id, decidedAt: sql`now()`, auditEventId, policyDecisionId: decisionId })
          .where(open).returning(columns.exception);
        return approved!;
      }));
    } },
];
