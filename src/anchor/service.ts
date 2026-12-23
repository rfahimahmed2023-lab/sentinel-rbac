import { sql } from "drizzle-orm";
import { recordAuditEvent } from "../db/audit.js";
import { type Database, type Transaction, withContext } from "../db/client.js";
import { type AnchorStore, AnchorTampered, isGenuine, NO_COMPANY, type SignedAnchor, signAnchor } from "./anchor.js";

/** What the store knows about a chain. */
export type Witness =
  | { status: "found"; anchor: SignedAnchor }
  /** Nothing has been anchored yet. */
  | { status: "none" }
  /** The store could not be reached, so nothing was compared. */
  | { status: "unavailable" }
  /** The store's own content was changed or was not signed by this app. */
  | { status: "untrusted"; detail: string };

export interface ChainPoint {
  headSequence: number;
  headHash: string;
  /** The hash of the event that was asked for. Null if there is no such event. */
  hash: string | null;
}

/** Reads the head of the selected chain and the hash of one event, in one snapshot. */
export async function chainPoint(tx: Transaction, sequence: number): Promise<ChainPoint> {
  const { rows } = await tx.execute<{ head_sequence: string; head_hash: string; hash: string | null }>(sql`
    select head_sequence, encode(head_hash, 'hex') as head_hash, encode(event_hash, 'hex') as hash
    from app.audit_chain_point(${sequence})`);
  const row = rows[0]!;
  return { headSequence: Number(row.head_sequence), headHash: row.head_hash, hash: row.hash };
}

export type AnchorOutcome =
  | { status: "anchored" | "unchanged"; sequence: number; headHash: string; anchoredAt: string }
  /** The chain has no events. */
  | { status: "empty" }
  /** The database no longer holds what was anchored. Nothing new is anchored, or it would hide that. */
  | { status: "mismatch"; sequence: number; expectedHash: string; actualHash: string | null }
  | { status: "untrusted"; detail: string }
  | { status: "unavailable" };

export type AnchorService = ReturnType<typeof createAnchorService>;

export function createAnchorService({ db, store, key }: { db: Database; store: AnchorStore; key: Uint8Array }) {
  const contextOf = (chainId: string) => (chainId === NO_COMPANY ? {} : { organizationId: chainId });

  function failed(error: unknown): { status: "unavailable" } | { status: "untrusted"; detail: string } {
    if (error instanceof AnchorTampered) return { status: "untrusted", detail: error.message };
    console.error("The anchor store failed:", error instanceof Error ? error.message : error);
    return { status: "unavailable" };
  }

  async function witness(chainId: string): Promise<Witness> {
    try {
      const anchor = await store.latest(chainId);
      if (!anchor) return { status: "none" };
      if (!isGenuine(key, anchor)) return { status: "untrusted", detail: "The newest anchor has a wrong signature." };
      return { status: "found", anchor };
    } catch (error) {
      return failed(error);
    }
  }

  /** Copies the newest hash of one chain to the store, after checking that the last copy still fits. */
  async function anchor(chainId: string): Promise<AnchorOutcome> {
    const known = await witness(chainId);
    if (known.status === "unavailable" || known.status === "untrusted") return known;
    const previous = known.status === "found" ? known.anchor : undefined;
    const point = await withContext(db, contextOf(chainId), (tx) => chainPoint(tx, previous?.sequence ?? 0));
    if (previous && point.hash !== previous.headHash) {
      return { status: "mismatch", sequence: previous.sequence, expectedHash: previous.headHash, actualHash: point.hash };
    }
    if (point.headSequence === 0) return { status: "empty" };
    if (previous && previous.sequence >= point.headSequence) {
      return { status: "unchanged", sequence: previous.sequence, headHash: previous.headHash, anchoredAt: previous.anchoredAt };
    }
    const next = { sequence: point.headSequence, headHash: point.headHash, anchoredAt: new Date().toISOString() };
    try {
      await store.append(signAnchor(key, { chainId, ...next }));
    } catch (error) {
      return failed(error);
    }
    return { status: "anchored", ...next };
  }

  /**
   * Anchors every chain. A problem is written to the server log as well as the audit log, because
   * someone who rewrote the database can also remove the audit event.
   */
  async function anchorAll(): Promise<Record<AnchorOutcome["status"], number>> {
    const counts = { anchored: 0, unchanged: 0, empty: 0, mismatch: 0, untrusted: 0, unavailable: 0 };
    const { rows } = await db.execute<{ chain_id: string }>(sql`select app.audit_chain_ids() as chain_id`);
    for (const { chain_id: chainId } of rows) {
      const outcome = await anchor(chainId);
      counts[outcome.status]++;
      if (outcome.status !== "mismatch" && outcome.status !== "untrusted") continue;
      console.error("ALERT: the audit log does not match its external anchor:", { chainId, ...outcome });
      const context = contextOf(chainId);
      await withContext(db, context, (tx) => recordAuditEvent(tx, {
        organizationId: context.organizationId ?? null, actorType: "system", action: "audit.anchor_failed",
        outcome: "failure", severity: "critical", changes: { ...outcome },
      }));
    }
    return counts;
  }

  return { witness, anchor, anchorAll };
}
