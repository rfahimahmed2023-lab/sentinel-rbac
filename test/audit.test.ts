import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recordAuditEvent, verifyAuditChain } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { auditEvents, organizations } from "../src/db/schema/index.js";
import { closeAll, createCompany, db, errorCode, owner, RLS_OR_PRIVILEGE } from "./helpers.js";

let company: Awaited<ReturnType<typeof createCompany>>;
const record = (c: typeof company, action = "roles.updated") =>
  withContext(db, c, (tx) => recordAuditEvent(tx, {
    organizationId: c.organizationId, actorType: "user", actorUserId: c.userId, action, outcome: "success",
    changes: { name: { from: "a", to: "b" } }, ip: "203.0.113.7",
  }));
const verify = (c: typeof company) => withContext(db, c, verifyAuditChain);

/** What an attacker with full control of the tables could do: switch the guards off and edit. */
async function tamper(statement: string, params: unknown[]) {
  const client = await owner.connect();
  try {
    await client.query("alter table audit_events disable trigger user");
    expect((await client.query(statement, params)).rowCount).toBeGreaterThan(0);
  } finally {
    await client.query("alter table audit_events enable trigger user");
    client.release();
  }
}

/** Tampers, verifies in the same transaction, then rolls back so the next case starts clean. */
async function undoAfter(statements: string[], c: typeof company) {
  const client = await owner.connect();
  try {
    await client.query("begin");
    await client.query("alter table audit_events disable trigger user");
    for (const statement of statements) expect((await client.query(statement, [c.organizationId])).rowCount).toBeGreaterThan(0);
    await client.query("select set_config('app.organization_id', $1, true)", [c.organizationId]);
    return await verifyAuditChain(drizzle(client) as never);
  } finally {
    await client.query("rollback");
    client.release();
  }
}

beforeEach(async () => {
  company = await createCompany();
  for (let i = 0; i < 4; i++) await record(company);
});
afterAll(closeAll);

describe("audit chain", () => {
  it("links each event to the one before it, separately per company", async () => {
    const other = await createCompany();
    await record(other);
    const events = await withContext(db, company, (tx) => tx.select().from(auditEvents).orderBy(auditEvents.sequence));
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3, 4]);
    expect(events[0]!.previousHash).toEqual(Buffer.alloc(32));
    for (let i = 1; i < events.length; i++) expect(events[i]!.previousHash).toEqual(events[i - 1]!.hash);
    expect(await verify(company)).toEqual({ valid: true, verifiedCount: 4, headHash: events[3]!.hash.toString("hex") });
    expect(await verify(other)).toMatchObject({ valid: true, verifiedCount: 1 });
  });

  it("stays unbroken under concurrent writers", async () => {
    await Promise.all(Array.from({ length: 40 }, () => record(company)));
    expect(await verify(company)).toMatchObject({ valid: true, verifiedCount: 44 });
  });

  it("verifies the same in any time zone", async () => {
    const result = await withContext(db, company, async (tx) => {
      await tx.execute(sql`set local time zone 'Asia/Dhaka'`);
      return verifyAuditChain(tx);
    });
    expect(result.valid).toBe(true);
  });

  it("ignores a sequence, time or hash sent by the caller", async () => {
    await withContext(db, company, (tx) => tx.insert(auditEvents).values({
      organizationId: company.organizationId, actorType: "system", action: "org.updated", outcome: "success",
      sequence: 999, createdAt: new Date(0), hash: Buffer.alloc(32, 1), previousHash: Buffer.alloc(32, 1),
    }));
    expect(await verify(company)).toMatchObject({ valid: true, verifiedCount: 5 });
  });

  it("is undone together with the change it describes", async () => {
    await expect(withContext(db, company, async (tx) => {
      await tx.update(organizations).set({ name: "Changed" });
      await recordAuditEvent(tx, {
        organizationId: company.organizationId, actorType: "system", action: "org.updated", outcome: "success",
      });
      throw new Error("later failure");
    })).rejects.toThrow("later failure");
    expect(await verify(company)).toMatchObject({ valid: true, verifiedCount: 4 });
  });

  it("names the exact event that was changed or removed, with the hashes that prove it", async () => {
    const { rows } = await owner.query(
      "select encode(hash, 'hex') as hash from audit_events where organization_id = $1 order by sequence", [company.organizationId]);
    const recorded = rows.map((row) => row.hash as string);
    const other = expect.stringMatching(/^[0-9a-f]{64}$/);
    const wrong = "hash = decode(repeat('ab', 32), 'hex')";
    const recompute = "update audit_events e set hash = app.audit_event_hash(e) where organization_id = $1 and sequence = ";

    // Each case: what the attacker runs, then where the chain breaks and what it should say.
    const cases: [string[], number, string, unknown, unknown][] = [
      [["update audit_events set outcome = 'denied' where organization_id = $1 and sequence = 2"], 2, "content_changed", recorded[1], other],
      [["update audit_events set changes = '{}' where organization_id = $1 and sequence = 1"], 1, "content_changed", recorded[0], other],
      [[`update audit_events set ${wrong} where organization_id = $1 and sequence = 3`], 3, "content_changed", "ab".repeat(32), recorded[2]],
      // The attacker also gives the changed event a fresh, matching hash.
      [["update audit_events set action = 'org.fake' where organization_id = $1 and sequence = 2", `${recompute}2`], 2, "content_changed", recorded[1], other],
      [["update audit_events set action = 'org.fake' where organization_id = $1 and sequence = 4", `${recompute}4`], 4, "content_changed", recorded[3], other],
      [["delete from audit_events where organization_id = $1 and sequence = 1"], 1, "event_missing", recorded[0], null],
      [["delete from audit_events where organization_id = $1 and sequence = 2"], 2, "event_missing", recorded[1], null],
      [["delete from audit_events where organization_id = $1 and sequence in (2, 3)"], 2, "event_missing", null, null],
      [["delete from audit_events where organization_id = $1 and sequence = 4"], 4, "event_missing", recorded[3], null],
      [["delete from audit_events where organization_id = $1 and sequence > 2"], 3, "event_missing", null, null],
      [["delete from audit_events where organization_id = $1"], 1, "event_missing", null, null],
      [["update audit_events set sequence = 0 where organization_id = $1 and sequence = 1"], 0, "unexpected_event", null, recorded[0]],
      [["update audit_chain_heads set sequence = 3 where chain_id = $1"], 4, "unexpected_event", null, null],
    ];
    for (const [statements, brokenAtSequence, reason, expectedHash, actualHash] of cases) {
      const found = await undoAfter(statements, company);
      expect({ statements, ...found }).toEqual({ statements, valid: false, brokenAtSequence, reason, expectedHash, actualHash });
    }
    expect(await verify(company)).toMatchObject({ valid: true, verifiedCount: 4 });
  });

  it("detects a changed severity", async () => {
    await withContext(db, company, (tx) => recordAuditEvent(tx, {
      organizationId: company.organizationId, actorType: "system", action: "auth.refresh_token_reused",
      outcome: "denied", severity: "critical",
    }));
    expect(await verify(company)).toMatchObject({ valid: true, verifiedCount: 5 });
    await tamper("update audit_events set severity = 'info' where organization_id = $1 and sequence = 5", [company.organizationId]);
    expect(await verify(company)).toMatchObject({ valid: false, brokenAtSequence: 5 });
    await tamper("update audit_events set severity = 'critical' where organization_id = $1 and sequence = 1", [company.organizationId]);
    expect(await verify(company)).toMatchObject({ valid: false, brokenAtSequence: 1 });
  });
});

describe("audit access", () => {
  // Without "cascade", the v2 tables that point here already stop a truncate before the trigger does.
  it.each(["update audit_events set action = 'x.y'", "delete from audit_events", "truncate audit_events cascade"])(
    "blocks: %s", async (statement) => {
      expect(await errorCode(withContext(db, company, (tx) => tx.execute(sql.raw(statement))))).toBe(RLS_OR_PRIVILEGE);
      await expect(owner.query(statement)).rejects.toThrow(/append-only/);
    });

  it("hides the chain heads from the app", async () => {
    expect(await errorCode(db.execute(sql`select * from audit_chain_heads`))).toBe(RLS_OR_PRIVILEGE);
  });

  it("does not let the app write to another company or name another user as actor", async () => {
    const other = await createCompany();
    const write = (organizationId: string, actorUserId: string) => errorCode(withContext(db, company, (tx) =>
      recordAuditEvent(tx, { organizationId, actorType: "user", actorUserId, action: "a.b", outcome: "success" })));
    expect(await write(other.organizationId, company.userId)).toBe(RLS_OR_PRIVILEGE);
    expect(await write(company.organizationId, other.userId)).toBe(RLS_OR_PRIVILEGE);
    expect(await verify(other)).toMatchObject({ valid: true, verifiedCount: 0 });
  });

  it("keeps events that belong to no company in their own chain, hidden from companies", async () => {
    await withContext(db, {}, (tx) => recordAuditEvent(tx, {
      organizationId: null, actorType: "anonymous", action: "auth.login_failed", outcome: "failure",
    }));
    expect((await withContext(db, {}, verifyAuditChain)).valid).toBe(true);
    const seen = await withContext(db, company, (tx) => tx.select().from(auditEvents));
    expect(seen.every((e) => e.organizationId === company.organizationId)).toBe(true);
  });
});
