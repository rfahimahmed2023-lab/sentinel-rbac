/**
 * The policy enforcement point. It stands in front of everything under /api/v2, so no handler there runs without a
 * decision. For each request it reads the facts from the database, asks pdp.ts, writes the answer to the ledger, and
 * only then lets the request through. A path that is missing from the route table does not exist.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { TrieRouter } from "hono/router/trie-router";
import { AppError, demoRefusal, forbidden, notFound, notSignedIn } from "../auth/errors.js";
import type { AuthService } from "../auth/service.js";
import { limitRateByPerson } from "../auth/throttle.js";
import { audit, type EventDetails, type RequestInfo } from "../auth/trail.js";
import { type Database, setContext, type Transaction } from "../db/client.js";
import { auditEvents, memberships, policyDecisions, securityIncidents } from "../db/schema/index.js";
import { maskVisitor } from "../demo-access.js";
import type { AppEnv } from "../http/app.js";
import { bearerToken } from "../http/input.js";
import type { CompanyClaims } from "../orgs/service.js";
import { type Department, evaluate, type LiveMembership, type PolicyAction, type PolicyResult } from "./pdp.js";

/** One endpoint under /api/v2. `action` is required, so a route cannot be added without a policy for it. */
export interface PolicyRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  action: PolicyAction;
  /** The department the request is about, or null for none. Undefined if the path names nothing real: 404. */
  target: (params: Record<string, string>) => Department | null | undefined;
  /** Open to the shared demo accounts although it is not a GET. It must change nothing but the logs. */
  demo?: true;
  handle: (c: Context<AppEnv>) => Promise<Response>;
}

/** What a handler gets from the enforcement point. */
export interface Admission {
  claims: CompanyClaims;
  membership: LiveMembership;
  /** The only way to company data in v2: a transaction that row security limits to this person's department and tier. */
  run: <T>(work: (tx: Transaction, membership: LiveMembership) => Promise<T>) => Promise<T>;
}

export interface Ruling {
  result: PolicyResult;
  actorDepartment: Department | null;
  targetDepartment: Department | null;
  resourcePath: string;
  latencyUs: number;
}

const live = {
  id: memberships.id, status: memberships.status, offboardedAt: memberships.offboardedAt,
  tokenVersion: memberships.tokenVersion, department: memberships.department, workspaceTier: memberships.workspaceTier,
};

/**
 * Selects the company, the person, and where they stand now, so someone offboarded between the decision and this moment is
 * refused. It takes no lock on purpose: the kill-switch would have to wait for it, and a flood of requests could stall it.
 */
export async function enter(tx: Transaction, { organizationId, userId, tokenVersion }: CompanyClaims): Promise<LiveMembership> {
  await setContext(tx, { organizationId, userId });
  const [membership] = await tx.select(live).from(memberships)
    .where(and(eq(memberships.organizationId, organizationId), eq(memberships.userId, userId)));
  if (membership?.status !== "active" || membership.offboardedAt || membership.tokenVersion !== tokenVersion) throw notSignedIn();
  await setContext(tx, { organizationId, userId, department: membership.department, workspaceTier: membership.workspaceTier });
  return membership;
}

/** Writes a ruling to the ledger. The context must be the actor's own. */
async function writeRuling(tx: Transaction, claims: CompanyClaims, { result, ...facts }: Ruling, more: { auditEventId?: string; simulated?: true } = {}) {
  // Not read back with RETURNING: most people may not see the ledger, their own entries included.
  const id = randomUUID();
  await tx.insert(policyDecisions).values({ id, organizationId: claims.organizationId, actorUserId: claims.userId, ...result, ...facts, ...more });
  return id;
}

/** Writes a refusal, real or rehearsed, to the hash chain and to the ledger. */
export async function recordRefusal(
  tx: Transaction, claims: CompanyClaims, info: RequestInfo, ruling: Ruling, event: Pick<EventDetails, "action" | "severity" | "changes">, simulated?: true,
) {
  const { result, targetDepartment, resourcePath } = ruling;
  await audit(tx, info, claims.organizationId, claims.userId, {
    ...event, outcome: "denied", sessionId: claims.sessionId, targetType: "policy", targetId: result.ruleId,
    changes: { reason: result.ruleId, path: resourcePath, target_department: targetDepartment, ...event.changes },
  });
  // This transaction holds the chain's head, so its newest event is the one just written.
  const [evidence] = await tx.select({ id: auditEvents.id, hash: auditEvents.hash }).from(auditEvents)
    .where(eq(auditEvents.organizationId, claims.organizationId)).orderBy(desc(auditEvents.sequence)).limit(1);
  const decisionId = await writeRuling(tx, claims, ruling, { auditEventId: evidence!.id, ...(simulated && { simulated }) });
  return { decisionId, auditEventId: evidence!.id, evidenceHash: evidence!.hash };
}

export const microsecondsSince = (start: number) => Math.round((performance.now() - start) * 1000);

export function createPepProxy({ db, auth, routes }: { db: Database; auth: AuthService; routes: PolicyRoute[] }): MiddlewareHandler<AppEnv> {
  const table = new TrieRouter<PolicyRoute>();
  for (const route of routes) table.add(route.method, route.path, route);

  /** After 100 refusals in 15 minutes the person gets 429 and no more entries, as in v1, so nobody can bury real events. */
  async function refuse(claims: CompanyClaims, info: RequestInfo, ruling: Ruling): Promise<never> {
    const { ruleId, severity, reason } = ruling.result;
    await limitRateByPerson(db, "denied", claims, 100, 15 * 60);
    await db.transaction(async (tx) => {
      const { decisionId, auditEventId, evidenceHash } = await recordRefusal(tx, claims, info, ruling, {
        action: "access.denied", severity: severity === "critical" ? "critical" : "warning",
      });
      if (severity !== "high" && severity !== "critical") return;
      await tx.insert(securityIncidents).values({
        organizationId: claims.organizationId, severity, summary: reason, policyDecisionId: decisionId, auditEventId, evidenceHash,
      });
    });
    if (ruleId.startsWith("session.")) throw notSignedIn();
    if (ruleId === "step_up.required") throw new AppError(403, "step_up_required", "Enter your password again to continue.");
    throw new AppError(403, "forbidden", "You are not allowed to do this.");
  }

  return async (c, next) => {
    const start = performance.now();
    const [match] = table.match(c.req.method, c.req.path)[0];
    if (!match) throw notFound();
    const [route, params] = match as [PolicyRoute, Record<string, string>];

    const seen = await auth.inspect(bearerToken(c), c.var.info.ip);
    if (!seen) throw notSignedIn();
    if (seen.claims.visitorIp) c.set("info", maskVisitor(c.var.info));
    const { info } = c.var;
    const { membership, sessionLive } = seen;
    const { organizationId } = seen.claims;
    if (!organizationId) {
      if (!sessionLive) throw notSignedIn();
      return auth.deny(seen.claims, info, forbidden({ reason: "no_company", method: route.method, path: route.path }));
    }
    const claims = { ...seen.claims, organizationId };

    const targetDepartment = route.target(params);
    if (targetDepartment === undefined) throw notFound();
    if (claims.visitorIp && sessionLive && route.method !== "GET" && !route.demo) {
      return auth.deny(claims, info, demoRefusal({ method: route.method, path: route.path }));
    }
    const hasRecentStepUp = await auth.hasSteppedUp(claims, c.req.header("x-step-up-token") ?? "");

    const ruling = await db.transaction(async (tx): Promise<Ruling> => {
      await setContext(tx, claims);
      const { rows } = await tx.execute<{ open: boolean }>(
        sql`select ${targetDepartment}::department in (select app.jit_departments()) as open`);
      const result = evaluate({
        actor: { userId: claims.userId, tokenVersion: claims.tokenVersion }, membership, liveSessionValid: sessionLive,
        targetDepartment, action: route.action, activeJitGrant: rows[0]!.open === true, hasRecentStepUp,
      });
      const ruling = {
        result, actorDepartment: membership?.department ?? null, targetDepartment, resourcePath: c.req.path, latencyUs: microsecondsSince(start),
      };
      if (result.decision === "ALLOW") await writeRuling(tx, claims, ruling);
      return ruling;
    });
    // Nothing but an explicit ALLOW gets past this line.
    if (ruling.result.decision !== "ALLOW" || !membership) return refuse(claims, info, ruling);

    c.set("admission", {
      claims, membership,
      run: (work) => db.transaction(async (tx) => work(tx, await enter(tx, claims))),
    });
    await next();
  };
}
