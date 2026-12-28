/** The incident command center. Incidents open by themselves, in pep-proxy.ts. Here people work on them. */
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { AppError } from "../auth/errors.js";
import { limitRateByPerson } from "../auth/throttle.js";
import type { Database, Transaction } from "../db/client.js";
import { auditEvents, incidentStatus, policyDecisions, policySeverity, securityIncidents as incidents } from "../db/schema/index.js";
import { body, isUuid, longText, pageLimit, query } from "../http/input.js";
import type { PolicyRoute } from "./pep-proxy.js";

/** One step at a time, and never back. */
const BEFORE = { investigating: "open", contained: "investigating", resolved: "contained" } as const;

const schemas = {
  list: z.strictObject({
    limit: pageLimit, status: z.enum(incidentStatus.enumValues).optional(), severity: z.enum(policySeverity.enumValues).optional(),
  }),
  triage: z.strictObject({ status: z.enum(["investigating", "contained", "resolved"]), resolutionNote: longText.min(10).optional() })
    .refine(({ status, resolutionNote }) => status !== "resolved" || resolutionNote, { path: ["resolutionNote"], message: "Say how it was resolved" }),
};

export interface Posture {
  activeDeskSessions: number;
  activeJitGrants: number;
  incidents: Record<(typeof incidentStatus.enumValues)[number], number>;
  /** Rehearsals are left out. The latencies are null if there were no decisions. */
  decisions24h: { allow: number; deny: number; p50LatencyUs: number | null; p95LatencyUs: number | null };
  chain: { sequence: number; headHash: string | null; headVerified: boolean; lastFullCheck: { valid: boolean; checkedAt: string } | null };
}

const list = (tx: Transaction, where: SQL | undefined) => tx.select({
  id: incidents.id, status: incidents.status, severity: incidents.severity, summary: incidents.summary,
  resolutionNote: incidents.resolutionNote, resolvedAt: incidents.resolvedAt, createdAt: incidents.createdAt, updatedAt: incidents.updatedAt,
  evidenceHash: sql<string>`encode(${incidents.evidenceHash}, 'hex')`,
  /** False if the audit event was changed after the incident had opened. */
  evidenceIntact: sql<boolean>`app.evidence_intact(${incidents.auditEventId}, ${incidents.evidenceHash})`,
  auditEvent: {
    id: auditEvents.id, sequence: auditEvents.sequence, action: auditEvents.action, createdAt: auditEvents.createdAt,
    hash: sql<string>`encode(${auditEvents.hash}, 'hex')`, previousHash: sql<string>`encode(${auditEvents.previousHash}, 'hex')`,
  },
  policyDecision: {
    id: policyDecisions.id, decision: policyDecisions.decision, ruleId: policyDecisions.ruleId, actorUserId: policyDecisions.actorUserId,
    actorName: sql<string>`(
      select coalesce(m.name, u.name) from users u left join memberships m on m.user_id = u.id and m.organization_id = app.current_organization_id()
      where u.id = ${policyDecisions.actorUserId})`,
    actorDepartment: policyDecisions.actorDepartment, targetDepartment: policyDecisions.targetDepartment,
    resourcePath: policyDecisions.resourcePath, latencyUs: policyDecisions.latencyUs, reason: policyDecisions.reason,
  },
}).from(incidents)
  .innerJoin(auditEvents, eq(auditEvents.id, incidents.auditEventId))
  .innerJoin(policyDecisions, eq(policyDecisions.id, incidents.policyDecisionId))
  .where(where).orderBy(desc(incidents.createdAt)).$dynamic();

export const incidentRoutes = (db: Database): PolicyRoute[] => [
  { method: "GET", path: "/api/v2/soc/incidents", action: "soc.respond",
    handle: async (c) => {
      const { limit, status, severity } = query(c, schemas.list);
      const { claims, run } = c.var.admission;
      return c.json({ incidents: await run((tx) => list(tx, and(
        eq(incidents.organizationId, claims.organizationId),
        status && eq(incidents.status, status), severity && eq(incidents.severity, severity),
      )).limit(limit)) });
    } },

  { method: "PATCH", path: "/api/v2/soc/incidents/:id", action: "soc.triage", target: ({ id }) => (isUuid(id) ? null : undefined),
    // Not finding it is no 404 yet: people who may see no incidents get the rule's answer, and responders the handler's.
    facts: async (tx, _c, { id }) => {
      const [cause] = await tx.select({ causedByUserId: policyDecisions.actorUserId }).from(incidents)
        .innerJoin(policyDecisions, eq(policyDecisions.id, incidents.policyDecisionId)).where(eq(incidents.id, id!));
      return cause ?? {};
    },
    handle: async (c) => {
      const { status, resolutionNote } = await body(c, schemas.triage);
      const { run, log } = c.var.admission;
      const id = c.req.param("id")!.toLowerCase();
      return c.json(await run(async (tx) => {
        const [moved] = await tx.update(incidents)
          .set({ status, ...(resolutionNote && { resolutionNote }), ...(status === "resolved" && { resolvedAt: sql`now()` }) })
          .where(and(eq(incidents.id, id), eq(incidents.status, BEFORE[status]))).returning({ id: incidents.id });
        const [incident] = await list(tx, eq(incidents.id, id));
        if (!incident) throw new AppError(404, "not_found", "Not found.");
        if (!moved) throw new AppError(409, "invalid_transition", `An incident that is ${incident.status} cannot become ${status}.`);
        await log(tx, {
          action: "soc.incident_updated", severity: "warning", targetType: "security_incident", targetId: id,
          changes: { from: BEFORE[status], to: status, ...(resolutionNote && { resolution_note: resolutionNote }) },
        });
        return incident;
      }));
    } },

  { method: "GET", path: "/api/v2/soc/posture", action: "soc.respond",
    handle: async (c) => {
      const { claims, run } = c.var.admission;
      query(c, z.strictObject({}));
      await limitRateByPerson(db, "posture", claims, 120, 60);
      const { rows } = await run((tx) => tx.execute<{ posture: Posture }>(sql`select app.soc_posture() as posture`));
      return c.json(rows[0]!.posture);
    } },
];
