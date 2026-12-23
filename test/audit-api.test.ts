import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csvCell } from "../src/audit/export.js";
import { createAuditService } from "../src/audit/service.js";
import { recordAuditEvent } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { anchors, app, type Browser, events, join, ORIGIN, signUp } from "./auth-helpers.js";
import { closeAll, db, owner } from "./helpers.js";

afterAll(closeAll);

/** An Owner, an Auditor and a Member, all signed in. */
async function company() {
  const boss = await signUp();
  await boss.browser.stepUp();
  const auditor = await join(boss.browser, "auditor");
  const member = await join(boss.browser, "member");
  await Promise.all([auditor.browser.stepUp(), member.browser.stepUp()]);
  const id = boss.organizationId;
  return { id, boss, auditor, member, path: `/orgs/${id}/audit-events` };
}
type Company = Awaited<ReturnType<typeof company>>;
type Event = Record<string, any>;

const add = (c: Company, event: Event = {}) =>
  withContext(db, { organizationId: c.id, userId: c.boss.userId }, (tx) => recordAuditEvent(tx, {
    organizationId: c.id, actorType: "user", actorUserId: c.boss.userId, action: "test.event", outcome: "success", ...event,
  }));
const list = async (by: Browser, c: Company, params: Record<string, string> = {}) =>
  (await by.get(`${c.path}?${new URLSearchParams(params)}`)).body as { events: Event[]; next: string | null };
const verify = (by: Browser, c: Company) => by.post(`${c.path}/verify`);
const download = (by: Browser, c: Company, body: unknown, userAgent = "test") =>
  app.request(`/v1${c.path}/export`, {
    method: "POST", body: JSON.stringify(body),
    headers: { origin: ORIGIN, "x-test-ip": by.ip, "user-agent": userAgent, authorization: `Bearer ${by.accessToken}`,
      "content-type": "application/json", "x-step-up-token": by.stepUpToken },
  });

/** Raw SQL by someone who controls the tables: guards off, change, guards on. */
async function tamper(statement: string, ...params: unknown[]) {
  const client = await owner.connect();
  try {
    await client.query("alter table audit_events disable trigger user");
    expect((await client.query(statement, params)).rowCount).toBeGreaterThan(0);
  } finally {
    await client.query("alter table audit_events enable trigger user");
    client.release();
  }
}
const chain = async (c: Company) => (await owner.query(
  "select sequence::int, encode(hash, 'hex') as hash from audit_events where organization_id = $1 order by sequence", [c.id])).rows;

/** Reads CSV by RFC 4180, independently of the code that writes it. */
function parseCsv(text: string): string[][] {
  return text.split("\r\n").slice(0, -1).map((line) => {
    const cells = line.match(/(?<=^|,)("(?:[^"]|"")*"|)(?=,|$)/g)!;
    return cells.map((cell) => cell.slice(1, -1).replaceAll('""', '"'));
  });
}

describe("who can use the audit log", () => {
  let a: Company;
  let b: Company;
  beforeAll(async () => { [a, b] = await Promise.all([company(), company()]); });
  const calls = (by: Browser, c: Company) => [
    () => by.get(c.path), () => verify(by, c), () => by.post(`${c.path}/export`, { format: "json" }),
  ];

  it("refuses a Member on every endpoint and logs each attempt", async () => {
    for (const call of calls(a.member.browser, a)) {
      expect(await call()).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
    }
    expect((await events(a.id, "access.denied")).map((e) => [e.actor_user_id, e.changes.permission])).toEqual(
      ["audit.read", "audit.read", "audit.export"].map((permission) => [a.member.userId, permission]));
    expect(await events(a.id, "audit.exported")).toEqual([]);
  });

  it("lets an Auditor use all of them", async () => {
    for (const call of calls(a.auditor.browser, a)) expect((await call()).status).toBe(200);
  });

  it("answers another company's Owner as if the company did not exist, and leaves no trace there", async () => {
    const before = await events(b.id);
    for (const call of calls(a.boss.browser, b)) expect((await call()).status).toBe(404);
    expect(await events(b.id)).toEqual(before);
  });

  it("returns nothing for another company's actor or cursor, and accepts no company in the request", async () => {
    await add(b);
    expect((await list(a.boss.browser, a, { actorId: b.boss.userId })).events).toEqual([]);
    const { next } = await list(b.boss.browser, b, { limit: "1" });
    for (const event of (await list(a.boss.browser, a, { cursor: next! })).events) {
      expect((await chain(a)).map((row) => row.hash)).toContain(event.hash);
    }
    expect((await a.boss.browser.get(`${a.path}?organizationId=${b.id}`)).status).toBe(400);
    expect((await download(a.boss.browser, a, { format: "json", organizationId: b.id })).status).toBe(400);
    const exported = await (await download(a.boss.browser, a, { format: "json" })).json() as { events: Event[] };
    const own = new Set((await chain(a)).map((row) => row.hash));
    expect(exported.events.length).toBeGreaterThan(5);
    for (const event of exported.events) expect(own).toContain(event.hash);
  });
});

describe("querying", () => {
  let c: Company;
  let by: Browser;
  beforeAll(async () => {
    c = await company();
    by = c.auditor.browser;
    for (let i = 0; i < 9; i++) {
      await add(c, { action: i % 2 ? "test.odd" : "test.even", severity: i % 3 ? "info" : "critical", changes: { i } });
    }
  });

  it("returns the newest first, with everything the hash covers", async () => {
    const { events: [newest] } = await list(by, c, { limit: "1" });
    expect(newest).toEqual({
      sequence: (await chain(c)).at(-1).sequence, id: expect.any(String), severity: "info", action: "test.even",
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/), outcome: "success",
      actorType: "user", actorId: c.boss.userId, sessionId: null, targetType: null, targetId: null, changes: { i: 8 },
      ip: null, userAgent: null, requestId: null, previousHash: expect.stringMatching(/^\w{64}$/), hash: (await chain(c)).at(-1).hash,
    });
  });

  it("pages through every event once, even while new ones arrive and times are equal", async () => {
    const start = await chain(c);
    await tamper("update audit_events set created_at = date_trunc('day', created_at) where organization_id = $1 and sequence > 3", c.id);
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(by, c, { limit: "4", ...(cursor && { cursor }) });
      expect(page.events.length).toBeLessThanOrEqual(4);
      seen.push(...page.events.map((e) => e.sequence));
      cursor = page.next;
      await add(c, { action: "test.late" });
    } while (cursor);
    const old = seen.filter((sequence) => sequence <= start.length);
    expect(old.toSorted((x, y) => x - y)).toEqual(start.map((row) => row.sequence));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("filters by action, actor, severity and time, alone and together", async () => {
    const numbers = async (params: Record<string, string>) => (await list(by, c, params)).events.map((e) => e.changes.i);
    expect(await numbers({ action: "test.odd" })).toHaveLength(4);
    expect((await numbers({ severity: "critical", action: "test.even" })).toSorted()).toEqual([0, 6]);
    const mine = await list(by, c, { actorId: c.auditor.userId, limit: "100" });
    expect(mine.events.length).toBeGreaterThan(0);
    expect(mine.events.every((e) => e.actorId === c.auditor.userId)).toBe(true);
    expect(await numbers({ actorId: randomUUID() })).toEqual([]);

    const d = await company();
    await add(d);
    const [event] = (await list(d.boss.browser, d, { action: "test.event" })).events;
    const at = Date.parse(event!.createdAt);
    const between = async (from: number, to: number) =>
      (await list(d.boss.browser, d, { action: "test.event", from: new Date(from).toISOString(), to: new Date(to).toISOString() })).events.length;
    expect(await between(at, at + 1)).toBe(1);
    expect(await between(at - 1000, at)).toBe(0);
    expect(await between(at + 1, at + 1000)).toBe(0);
  });

  it("rejects bad, unbounded and repeated parameters", async () => {
    for (const params of [
      "limit=0", "limit=101", "limit=1e9", "limit=-1", "limit=x", "cursor=1", "cursor=1_1;drop", "cursor=-1_1",
      "action=members", "action=%25", "action=a.b'or'1'='1", "actorId=1", "severity=high", "from=yesterday", "from=2026-01-01",
      "from=0000-01-01T00:00:00Z", "to=9999-12-31T23:59:59-12:00", "from=2026-02-02T00:00:00Z&to=2026-02-01T00:00:00Z",
      "severity=info&severity=critical", "sort=asc",
    ]) {
      expect([params, (await by.get(`${c.path}?${params}`)).status]).toEqual([params, 400]);
    }
    // The largest cursor the format allows must not reach PostgreSQL as an error.
    expect((await by.get(`${c.path}?cursor=${"9".repeat(16)}_${"9".repeat(15)}`)).status).toBe(200);
  });

  it("limits how often one person can ask", async () => {
    const d = await company();
    const statuses = await Promise.all(Array.from({ length: 125 }, () => d.auditor.browser.get(`${d.path}?limit=1`)));
    expect(statuses.filter((r) => r.status === 429)).toHaveLength(5);
    expect((await d.boss.browser.get(`${d.path}?limit=1`)).status).toBe(200);
  });

  it("gives up on a query that takes too long", async () => {
    const client = await owner.connect();
    try {
      await client.query("begin; lock table audit_events in access exclusive mode");
      const { status, body } = await by.get(c.path);
      expect([status, body.error.code]).toEqual([503, "took_too_long"]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  }, 15_000);
});

describe("verifying", () => {
  it("confirms an intact chain with its length and head, and records the check", async () => {
    const c = await company();
    const before = await chain(c);
    expect(await verify(c.auditor.browser, c)).toMatchObject({ status: 200 });
    const second = await verify(c.auditor.browser, c);
    const after = await chain(c);
    expect(second.body).toEqual({ valid: true, verifiedCount: before.length + 1, headHash: after[before.length].hash, anchor: { status: "none" } });
    expect(await events(c.id, "audit.chain_verified")).toHaveLength(2);
  });

  it("names the event changed by raw SQL, raises a critical event, and does not affect other companies", async () => {
    const [c, other] = await Promise.all([company(), company()]);
    const before = await chain(c);
    await tamper("update audit_events set actor_user_id = $2 where organization_id = $1 and sequence = 3", c.id, randomUUID());
    const { body } = await verify(c.auditor.browser, c);
    expect(body).toEqual({
      valid: false, brokenAtSequence: 3, reason: "content_changed",
      expectedHash: before[2].hash, actualHash: expect.stringMatching(/^\w{64}$/), anchor: { status: "none" },
    });
    expect(body.actualHash).not.toBe(body.expectedHash);
    expect(await events(c.id, "audit.chain_broken")).toEqual([expect.objectContaining({
      severity: "critical", outcome: "failure", actor_user_id: c.auditor.userId, changes: body,
    })]);
    expect((await verify(other.auditor.browser, other)).body.valid).toBe(true);
  });

  it("names a deleted event, and keeps doing so after new events are added", async () => {
    const c = await company();
    const before = await chain(c);
    await tamper("delete from audit_events where organization_id = $1 and sequence = 4", c.id);
    const broken = { valid: false, brokenAtSequence: 4, reason: "event_missing", expectedHash: before[3].hash, actualHash: null, anchor: { status: "none" } };
    expect((await verify(c.auditor.browser, c)).body).toEqual(broken);
    await add(c);
    expect((await verify(c.auditor.browser, c)).body).toEqual(broken);
  });

  it("notices when the newest event is deleted, also once later events have covered it", async () => {
    const c = await company();
    const before = await chain(c);
    const last = before.length;
    await tamper("delete from audit_events where organization_id = $1 and sequence = $2", c.id, last);
    const broken = { brokenAtSequence: last, reason: "event_missing", expectedHash: before[last - 1].hash };
    expect((await verify(c.auditor.browser, c)).body).toMatchObject(broken);
    expect((await verify(c.auditor.browser, c)).body).toMatchObject(broken);
  });

  it("stays valid while events are being written", async () => {
    const c = await company();
    const writes = Promise.all(Array.from({ length: 40 }, () => add(c)));
    for (let i = 0; i < 5; i++) expect((await verify(c.auditor.browser, c)).body.valid).toBe(true);
    await writes;
  });

  it("runs once at a time per company and 20 times in 10 minutes per person", async () => {
    const c = await company();
    const client = await owner.connect();
    await client.query("select pg_advisory_lock(3, hashtext($1))", [c.id]);
    expect(await verify(c.auditor.browser, c)).toMatchObject({ status: 409, body: { error: { code: "already_running" } } });
    await client.query("select pg_advisory_unlock(3, hashtext($1))", [c.id]);
    client.release();
    for (let i = 0; i < 19; i++) expect((await verify(c.auditor.browser, c)).status).toBe(200);
    expect((await verify(c.auditor.browser, c)).status).toBe(429);
  });
});

describe("exporting", () => {
  it("gives the same filtered events as JSON and CSV, and logs who took what", async () => {
    const c = await company();
    for (let i = 0; i < 3; i++) await add(c, { severity: "critical", changes: { note: 'a "quoted", value\r\nand é' } });
    await add(c);
    const count = (await chain(c)).length;

    const json = await download(c.auditor.browser, c, { format: "json", severity: "critical" });
    expect(json.headers.get("content-disposition")).toMatch(/^attachment; filename="audit-log-\d{4}-\d\d-\d\d\.json"$/);
    const file = await json.json() as { export: Event; events: Event[] };
    expect(file.export).toMatchObject({ organizationId: c.id, count: 3, throughSequence: count, filters: { severity: "critical" } });
    expect(file.events).toEqual((await list(c.boss.browser, c, { severity: "critical" })).events);

    const csv = await download(c.auditor.browser, c, { format: "csv", severity: "critical" });
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("cache-control")).toBe("no-store");
    expect(csv.headers.get("x-event-count")).toBe("3");
    const [header, ...rows] = parseCsv(await csv.text());
    expect(rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i]])))).toEqual(file.events.map((event) =>
      Object.fromEntries(header!.map((name) => [name, name === "changes" ? JSON.stringify(event[name]) : String(event[name] ?? "")]))));

    expect(await events(c.id, "audit.exported")).toEqual(["json", "csv"].map((format, i) => expect.objectContaining({
      actor_user_id: c.auditor.userId, severity: "warning", outcome: "success",
      changes: { format, events: 3, filters: { severity: "critical" }, through_sequence: count + i },
    })));
    expect((await verify(c.auditor.browser, c)).body.valid).toBe(true);
  });

  it("needs the password from the last five minutes, for every role and format", async () => {
    const c = await company();
    const steppedUp = c.auditor.browser.stepUpToken;
    const othersProof = new Map([[c.boss, steppedUp], [c.auditor, c.boss.browser.stepUpToken]] as [unknown, string][]);
    for (const person of [c.boss, c.auditor]) {
      // None, an access token in its place, garbage, and someone else's proof.
      for (const wrong of ["", person.browser.accessToken, "x.y.z", othersProof.get(person)!]) {
        person.browser.stepUpToken = wrong;
        for (const format of ["json", "csv"]) {
          const response = await download(person.browser, c, { format });
          expect([response.status, ((await response.json()) as Event).error.code]).toEqual([403, "step_up_required"]);
        }
      }
    }
    expect(await events(c.id, "audit.exported")).toEqual([]);
    expect((await events(c.id, "access.denied")).filter((e) => e.changes.reason === "step_up_required")).toHaveLength(16);
    c.auditor.browser.stepUpToken = steppedUp;
    expect((await download(c.auditor.browser, c, { format: "csv" })).status).toBe(200);
    // Reading and checking stay open without it.
    c.auditor.browser.stepUpToken = "";
    expect((await c.auditor.browser.get(c.path)).status).toBe(200);
    expect((await verify(c.auditor.browser, c)).status).toBe(200);
  });

  it("logs the export before any data is read, so an aborted download is on record", async () => {
    const c = await company();
    const response = await download(c.auditor.browser, c, { format: "csv" });
    await response.body!.cancel();
    expect(await events(c.id, "audit.exported")).toHaveLength(1);
  });

  it.each(["=HYPERLINK(\"http://evil\",\"x\")", "+1+1", "-2+3", "@SUM(A1)", "\t=1+1", "\r=1+1", "\n=1+1", "  =1+1", "＝1+1", "=cmd|' /C calc'!A0"])(
    "turns the formula %j into text", (payload) => {
      expect(csvCell(payload)).toBe(`"'${payload.replaceAll('"', '""')}"`);
    });

  it("leaves harmless values alone and cannot be broken out of with quotes", () => {
    expect(csvCell("a=b")).toBe('"a=b"');
    expect(csvCell(7)).toBe('"7"');
    expect(csvCell(null)).toBe("");
    expect(csvCell('x",=1+1,"')).toBe('"x"",=1+1,"""');
  });

  it("neutralises a formula that an attacker sends as their browser name", async () => {
    const c = await company();
    const payload = `=cmd|' /C calc'!A0","=1+1`;
    const refused = await app.request("/v1/auth/login", {
      method: "POST", body: JSON.stringify({ email: c.boss.email, password: "wrong" }),
      headers: { origin: ORIGIN, "content-type": "application/json", "x-test-ip": "10.9.8.7", "user-agent": payload },
    });
    expect(refused.status).toBe(401);
    const [header, ...rows] = parseCsv(await (await download(c.auditor.browser, c, { format: "csv" })).text());
    const cells = rows.map((row) => row[header!.indexOf("userAgent")]);
    expect(cells).toContain(`'${payload}`);
    for (const row of rows) {
      expect(row).toHaveLength(header!.length);
      for (const cell of row) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
    }
  });

  it("refuses an export over the limit instead of cutting it short, and leaves out later events", async () => {
    const c = await company();
    const claims = { userId: c.boss.userId, sessionId: randomUUID(), organizationId: c.id };
    const info = { ip: "10.0.0.1", userAgent: null, requestId: "test" };
    const size = (await chain(c)).length;
    const small = createAuditService({ db, anchors, maxExport: size, batchSize: 2 });
    const data = await small.startExport(claims, {}, "json", info);
    await add(c);
    const found: Event[] = [];
    for await (const batch of data.batches) { expect(batch.length).toBeLessThanOrEqual(2); found.push(...batch); }
    expect(found.map((e) => e.sequence)).toEqual(Array.from({ length: size }, (_, i) => size - i));
    await expect(small.startExport(claims, {}, "json", info)).rejects.toMatchObject({ status: 400, code: "export_too_large" });
    expect(await events(c.id, "audit.exported")).toHaveLength(1);
  });

  it("stops a running download when the person is removed", async () => {
    const c = await company();
    const claims = { userId: c.auditor.userId, sessionId: randomUUID(), organizationId: c.id };
    const service = createAuditService({ db, anchors, batchSize: 2 });
    const { batches } = await service.startExport(claims, {}, "json", { ip: "10.0.0.1", userAgent: null, requestId: "test" });
    expect((await batches.next()).value).toHaveLength(2);
    await c.boss.browser.send("DELETE", `/orgs/${c.id}/members/${c.auditor.membershipId}`);
    await expect(batches.next()).rejects.toMatchObject({ status: 404 });
  });

  it("allows 20 an hour per person", async () => {
    const c = await company();
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await download(c.auditor.browser, c, { format: "json", action: "no.match" })).status);
    expect(statuses).toEqual([...Array(20).fill(200), 429]);
  });
});
