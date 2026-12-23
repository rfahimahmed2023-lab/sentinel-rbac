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

export interface ChainCheck {
  valid: boolean;
  eventsChecked: number;
  firstBadSequence: number | null;
  problem: string | null;
}

/** Recomputes every hash in the selected company's chain. Reads the whole log, so run it as a job. */
export async function verifyAuditChain(tx: Transaction): Promise<ChainCheck> {
  const { rows } = await tx.execute<{
    valid: boolean;
    events_checked: string;
    first_bad_sequence: string | null;
    problem: string | null;
  }>(sql`select * from app.verify_audit_chain()`);
  const row = rows[0]!;
  return {
    valid: row.valid,
    eventsChecked: Number(row.events_checked),
    firstBadSequence: row.first_bad_sequence === null ? null : Number(row.first_bad_sequence),
    problem: row.problem,
  };
}
