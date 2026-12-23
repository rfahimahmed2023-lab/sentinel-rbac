import { sql } from "drizzle-orm";
import type { Transaction } from "./client.js";
import { auditEvents } from "./schema/index.js";

export type NewAuditEvent = Omit<
  typeof auditEvents.$inferInsert,
  "id" | "sequence" | "createdAt" | "previousHash" | "hash"
>;

/**
 * Writes one event in the caller's transaction, so the event and the change it describes are
 * saved together or not at all. Call it last: it makes other writers in the company wait.
 * Never put passwords, tokens or other secrets in `changes`.
 */
export async function recordAuditEvent(tx: Transaction, event: NewAuditEvent): Promise<void> {
  await tx.insert(auditEvents).values(event);
}

export type ChainProblem = "content_changed" | "event_missing" | "unexpected_event";

/** Hashes are lowercase hex. */
export type ChainCheck =
  | { valid: true; verifiedCount: number; headHash: string }
  | {
      valid: false;
      /** The first event that is wrong or missing. */
      brokenAtSequence: number;
      reason: ChainProblem;
      /** What the chain recorded for that event. Null if nothing that is left names it. */
      expectedHash: string | null;
      /** What the event hashes to now. Null if it is missing. */
      actualHash: string | null;
    };

/** Recomputes every hash in the selected company's chain, from the first event to the latest. */
export async function verifyAuditChain(tx: Transaction): Promise<ChainCheck> {
  const { rows } = await tx.execute<{
    verified_count: string; head_hash: string; broken_at: string | null;
    reason: ChainProblem; expected_hash: string | null; actual_hash: string | null;
  }>(sql`
    select verified_count, encode(head_hash, 'hex') as head_hash, broken_at, reason,
      encode(expected_hash, 'hex') as expected_hash, encode(actual_hash, 'hex') as actual_hash
    from app.verify_audit_chain()`);
  const row = rows[0]!;
  return row.broken_at === null
    ? { valid: true, verifiedCount: Number(row.verified_count), headHash: row.head_hash }
    : {
        valid: false, brokenAtSequence: Number(row.broken_at), reason: row.reason,
        expectedHash: row.expected_hash, actualHash: row.actual_hash,
      };
}
