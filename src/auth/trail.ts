/** Writes events to the right company's audit chain. */
import { and, asc, eq } from "drizzle-orm";
import { type NewAuditEvent, recordAuditEvent } from "../db/audit.js";
import { type Database, setContext, type Transaction } from "../db/client.js";
import { memberships, organizations } from "../db/schema/index.js";
import type { AccessClaims } from "./access-token.js";
import { AccessDenied, type DenialDetails } from "./errors.js";
import { limitRateByPerson } from "./throttle.js";

export interface RequestInfo {
  ip: string;
  userAgent: string | null;
  requestId: string;
  /** The address serves only to slow down abuse and is never written where other people can read it. */
  masked?: true;
}

export type EventDetails = Pick<NewAuditEvent, "action" | "outcome"> &
  Partial<Pick<NewAuditEvent, "severity" | "targetType" | "targetId" | "changes" | "sessionId">>;

/** Writes to one company's chain, or to the no-company chain. Changes the context, so call it last. */
export async function audit(
  tx: Transaction, { masked, ip, ...request }: RequestInfo, organizationId: string | null, userId: string | null, event: EventDetails,
): Promise<void> {
  await setContext(tx, { ...(organizationId && { organizationId }), ...(userId && { userId }) });
  await recordAuditEvent(tx, {
    ...event, ...request, ip: masked ? null : ip, organizationId, actorUserId: userId, actorType: userId ? "user" : "anonymous",
  });
}

/** The user's active companies, longest-standing first. Changes the context. */
export async function companiesOf(tx: Transaction, userId: string) {
  await setContext(tx, { userId });
  return tx
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug, tokenVersion: memberships.tokenVersion })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(organizations.status, "active")))
    .orderBy(asc(memberships.createdAt), asc(memberships.id));
}

/**
 * Writes to every company the user belongs to, because a threat to the account threatens each of
 * them. Chains are locked in id order, so two of these cannot deadlock.
 */
export async function auditEverywhere(
  tx: Transaction, info: RequestInfo, userId: string, actorId: string | null, event: EventDetails,
): Promise<void> {
  const ids = (await companiesOf(tx, userId)).map((company) => company.id).sort();
  for (const id of ids.length ? ids : [null]) {
    await audit(tx, info, id, actorId, { targetType: "user", targetId: userId, ...event });
  }
}

/**
 * Logs a refused attempt in the caller's own company. After 100 in 15 minutes the caller gets 429
 * and no further entries, so an insider cannot bury real events under noise.
 */
export async function recordDenial(
  db: Database, claims: AccessClaims, info: RequestInfo, { targetType, targetId, ...changes }: DenialDetails,
): Promise<void> {
  await limitRateByPerson(db, "denied", claims, 100, 15 * 60);
  await db.transaction((tx) => audit(tx, info, claims.organizationId, claims.userId, {
    action: "access.denied", outcome: "denied", severity: "warning", sessionId: claims.sessionId, changes,
    ...(targetType && { targetType }), ...(targetId && { targetId }),
  }));
}

/** Runs a transaction. If it is refused, its changes are undone and the refusal is still logged. */
export async function auditedTransaction<T>(
  db: Database, claims: AccessClaims, info: RequestInfo, work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (error instanceof AccessDenied) await recordDenial(db, claims, info, error.details);
    throw error;
  }
}
