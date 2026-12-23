import { and, desc, eq, gte, lt, lte, max, sql } from "drizzle-orm";
import { AppError, forbidden, hidden } from "../auth/errors.js";
import { limitRate, limitRateByPerson } from "../auth/throttle.js";
import { audit, auditedTransaction, type RequestInfo } from "../auth/trail.js";
import { type AnchorService, chainPoint, type Witness } from "../anchor/service.js";
import { type ChainCheck, type ChainProblem, verifyAuditChain } from "../db/audit.js";
import { type Database, setContext, type Transaction, withContext } from "../db/client.js";
import { auditEvents } from "../db/schema/index.js";
import { findMember } from "../orgs/access.js";
import type { CompanyClaims } from "../orgs/service.js";

export interface AuditFilters {
  action?: string | undefined;
  actorId?: string | undefined;
  severity?: "info" | "warning" | "critical" | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
}

const MINUTE = 60;
const READ_TIMEOUT_SECONDS = 5;
const VERIFY_TIMEOUT_SECONDS = 30;

/** Exactly what the hash covers, plus the hashes. Times keep the microseconds the hash was made with. */
const columns = {
  sequence: auditEvents.sequence,
  id: auditEvents.id,
  createdAt: sql<string>`to_char(${auditEvents.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  severity: auditEvents.severity,
  action: auditEvents.action,
  outcome: auditEvents.outcome,
  actorType: auditEvents.actorType,
  actorId: auditEvents.actorUserId,
  sessionId: auditEvents.sessionId,
  targetType: auditEvents.targetType,
  targetId: auditEvents.targetId,
  changes: auditEvents.changes,
  ip: auditEvents.ip,
  userAgent: auditEvents.userAgent,
  requestId: auditEvents.requestId,
  previousHash: sql<string>`encode(${auditEvents.previousHash}, 'hex')`,
  hash: sql<string>`encode(${auditEvents.hash}, 'hex')`,
};

const matching = (organizationId: string, { action, actorId, severity, from, to }: AuditFilters) => and(
  eq(auditEvents.organizationId, organizationId),
  action ? eq(auditEvents.action, action) : undefined,
  actorId ? eq(auditEvents.actorUserId, actorId) : undefined,
  severity ? eq(auditEvents.severity, severity) : undefined,
  from ? gte(auditEvents.createdAt, from) : undefined,
  to ? lt(auditEvents.createdAt, to) : undefined,
);

/**
 * One page, newest first. The cursor is the time and sequence of the last event, so a page costs
 * the same however deep it is, and new events never shift the pages after it.
 */
async function page(tx: Transaction, where: ReturnType<typeof matching>, limit: number, cursor?: string) {
  const [micros, sequence] = cursor?.split("_") ?? [];
  const rows = await tx
    .select({ ...columns, cursor: sql<string>`(extract(epoch from ${auditEvents.createdAt}) * 1000000)::bigint || '_' || ${auditEvents.sequence}` })
    .from(auditEvents)
    .where(and(where, cursor
      ? sql`(${auditEvents.createdAt}, ${auditEvents.sequence})
          < ('epoch'::timestamptz + ${micros}::bigint * interval '1 microsecond', ${sequence}::bigint)`
      : undefined))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.sequence))
    .limit(limit + 1);
  const next = rows.length > limit ? rows[limit - 1]!.cursor : null;
  return { events: rows.slice(0, limit).map(({ cursor: _, ...event }) => event), next };
}

export type AuditPage = Awaited<ReturnType<typeof page>>;
export type AuditEvent = AuditPage["events"][number];

/** Stops a query that runs too long, so nobody can keep the database busy with costly filters. */
async function bounded<T>(tx: Transaction, seconds: number, work: () => Promise<T>): Promise<T> {
  await tx.execute(sql`select set_config('statement_timeout', ${String(seconds * 1000)}, true)`);
  try {
    return await work();
  } catch (error) {
    if (((error as Error).cause as { code?: string } | undefined)?.code !== "57014") throw error;
    throw new AppError(503, "took_too_long", "This took too long. Try a shorter date range.");
  }
}

export interface AuditExport {
  organizationId: string;
  exportedAt: string;
  filters: AuditFilters;
  count: number;
  /** The newest event in the company when the export began. Later events are left out. */
  throughSequence: number;
  batches: AsyncGenerator<AuditEvent[]>;
}

/** What the external anchor says. "matched" is the only status that rules out a rewritten database. */
export type AnchorReport =
  | { status: "matched" | "mismatch"; sequence: number; anchoredAt: string }
  | { status: "none" | "unavailable" | "untrusted" };

export type Verification =
  | (Extract<ChainCheck, { valid: true }> & { anchor: AnchorReport })
  | {
      valid: false;
      /** For anchor_mismatch: the anchored event. The change is there or earlier. Null if the anchor itself is damaged. */
      brokenAtSequence: number | null;
      reason: ChainProblem | "anchor_mismatch" | "anchor_untrusted";
      expectedHash: string | null;
      actualHash: string | null;
      anchor: AnchorReport;
    };

/** Combines the chain's own check with the copy kept outside the database. */
async function crossCheck(tx: Transaction, chain: ChainCheck, witness: Witness): Promise<Verification> {
  if (witness.status === "untrusted") {
    const anchor = { status: "untrusted" } as const;
    return chain.valid
      ? { valid: false, brokenAtSequence: null, reason: "anchor_untrusted", expectedHash: null, actualHash: null, anchor }
      : { ...chain, anchor };
  }
  if (witness.status !== "found") return { ...chain, anchor: { status: witness.status } };
  const { sequence, headHash, anchoredAt } = witness.anchor;
  const { hash } = await chainPoint(tx, sequence);
  if (hash === headHash) return { ...chain, anchor: { status: "matched", sequence, anchoredAt } };
  const anchor = { status: "mismatch", sequence, anchoredAt } as const;
  return chain.valid
    ? { valid: false, brokenAtSequence: sequence, reason: "anchor_mismatch", expectedHash: headHash, actualHash: hash, anchor }
    : { ...chain, anchor };
}

export type AuditService = ReturnType<typeof createAuditService>;

export function createAuditService({ db, anchors, maxExport = 100_000, batchSize = 1000 }: {
  db: Database;
  anchors: AnchorService;
  maxExport?: number;
  batchSize?: number;
}) {
  async function* batches(
    claims: CompanyClaims, where: ReturnType<typeof matching>, info: RequestInfo,
  ): AsyncGenerator<AuditEvent[]> {
    let cursor: string | undefined;
    do {
      // A transaction per batch, so a slow download holds no connection. Access is checked again
      // each time, so removing someone also stops a download that is already running.
      const { events, next } = await auditedTransaction(db, claims, info, async (tx) => {
        await setContext(tx, claims);
        const member = await findMember(tx, { userId: claims.userId });
        if (!member?.active) throw hidden({ reason: "not_a_member" });
        if (!member.permissions.has("audit.export")) throw forbidden({ reason: "missing_permission", permission: "audit.export" });
        return bounded(tx, READ_TIMEOUT_SECONDS, () => page(tx, where, batchSize, cursor));
      });
      yield events;
      cursor = next ?? undefined;
    } while (cursor);
  }

  return {
    async list(claims: CompanyClaims, filters: AuditFilters, { limit, cursor }: { limit: number; cursor?: string | undefined }) {
      await limitRateByPerson(db, "audit-read", claims, 120, MINUTE);
      return withContext(db, claims, (tx) =>
        bounded(tx, READ_TIMEOUT_SECONDS, () => page(tx, matching(claims.organizationId, filters), limit, cursor)));
    },

    /** Checks the whole chain, then records the result. The recorded event is not part of the check. */
    async verify(claims: CompanyClaims, info: RequestInfo): Promise<Verification> {
      const { organizationId, userId, sessionId } = claims;
      await limitRateByPerson(db, "audit-verify", claims, 20, 10 * MINUTE);
      // Before the transaction, so a slow store holds no connection.
      const witness = await anchors.witness(organizationId);
      return withContext(db, claims, async (tx) => {
        const { rows } = await tx.execute<{ free: boolean }>(
          sql`select pg_try_advisory_xact_lock(3, hashtext(${organizationId})) as free`);
        if (!rows[0]!.free) throw new AppError(409, "already_running", "A check is already running. Try again in a moment.");
        const result = await bounded(tx, VERIFY_TIMEOUT_SECONDS, async () =>
          crossCheck(tx, await verifyAuditChain(tx), witness));
        await audit(tx, info, organizationId, userId, {
          sessionId, targetType: "organization", targetId: organizationId, changes: { ...result },
          ...(result.valid
            ? { action: "audit.chain_verified", outcome: "success" }
            : { action: "audit.chain_broken", outcome: "failure", severity: "critical" }),
        });
        return result;
      });
    },

    /** Copies the newest hash to the external store now, instead of at the next scheduled run. */
    async anchor(claims: CompanyClaims, info: RequestInfo) {
      const { organizationId, userId, sessionId } = claims;
      // Also for a demo account as a whole, because each anchor stays in the outside store for a long time.
      await limitRate(db, `audit-anchor:${userId}`, 10, 10 * MINUTE);
      const { status, ...details } = await anchors.anchor(organizationId);
      const done = status === "anchored" || status === "unchanged";
      await withContext(db, claims, (tx) => audit(tx, info, organizationId, userId, {
        sessionId, targetType: "organization", targetId: organizationId, changes: { status, ...details },
        action: done ? "audit.anchored" : "audit.anchor_failed", outcome: done ? "success" : "failure",
        severity: done ? "info" : status === "unavailable" ? "warning" : "critical",
      }));
      if (done) return details as { sequence: number; headHash: string; anchoredAt: string };
      if (status === "unavailable") throw new AppError(503, "anchor_unavailable", "The anchor store cannot be reached. Try again later.");
      throw new AppError(409, "anchor_mismatch", "The audit log does not match its last anchor. Run a check for details.");
    },

    /**
     * Logs the export before any data leaves, so a download that is cut off is on record too.
     * An export that is too large is refused rather than cut short, which an auditor could miss.
     */
    async startExport(claims: CompanyClaims, filters: AuditFilters, format: string, info: RequestInfo): Promise<AuditExport> {
      const { organizationId, userId, sessionId } = claims;
      await limitRateByPerson(db, "audit-export", claims, 20, 60 * MINUTE);
      const { count, throughSequence, where } = await withContext(db, claims, async (tx) => {
        const [newest] = await tx.select({ sequence: max(auditEvents.sequence) }).from(auditEvents)
          .where(eq(auditEvents.organizationId, organizationId));
        const throughSequence = newest?.sequence ?? 0;
        // Events are only ever added after this one, so every batch sees the same log.
        const where = and(matching(organizationId, filters), lte(auditEvents.sequence, throughSequence));
        const count = await bounded(tx, READ_TIMEOUT_SECONDS, () =>
          tx.$count(tx.select({ id: auditEvents.id }).from(auditEvents).where(where).limit(maxExport + 1).as("found")));
        if (count > maxExport) {
          throw new AppError(400, "export_too_large", `An export holds up to ${maxExport} events. Choose a shorter date range.`);
        }
        await audit(tx, info, organizationId, userId, {
          action: "audit.exported", outcome: "success", severity: "warning", sessionId,
          targetType: "organization", targetId: organizationId,
          changes: { format, filters, events: count, through_sequence: throughSequence },
        });
        return { count, throughSequence, where };
      });
      return {
        organizationId, exportedAt: new Date().toISOString(), filters, count, throughSequence,
        batches: batches(claims, where, info),
      };
    },
  };
}
