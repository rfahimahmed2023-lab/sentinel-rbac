import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateBucketCommand, DeleteObjectCommand, PutBucketVersioningCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AnchorStore, AnchorTampered, NO_COMPANY, signAnchor } from "../src/anchor/anchor.js";
import { createFileAnchorStore } from "../src/anchor/file-store.js";
import { createS3AnchorStore } from "../src/anchor/s3-store.js";
import { createAnchorService } from "../src/anchor/service.js";
import { createWebhookAnchorStore } from "../src/anchor/webhook-store.js";
import { createAuditService } from "../src/audit/service.js";
import { recordAuditEvent, verifyAuditChain } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { anchorKey, anchors, anchorStore, buildApp, events, join as joinCompany, signUp } from "./auth-helpers.js";
import { closeAll, db, owner } from "./helpers.js";

afterAll(closeAll);
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

/**
 * A rogue administrator with full control of the database: guards off, history changed, every hash
 * recomputed from the first event on, and the recorded head moved to match.
 */
async function rewriteHistory(organizationId: string, change: string) {
  const client = await owner.connect();
  try {
    await client.query("begin");
    await client.query("alter table audit_events disable trigger user");
    await client.query(change, [organizationId]);
    const { rows } = await client.query("select id from audit_events where organization_id = $1 order by sequence", [organizationId]);
    let previous = Buffer.alloc(32);
    for (const [i, { id }] of rows.entries()) {
      await client.query("update audit_events set sequence = $2, previous_hash = $3 where id = $1", [id, i + 1, previous]);
      const hashed = await client.query("update audit_events e set hash = app.audit_event_hash(e) where id = $1 returning hash", [id]);
      previous = hashed.rows[0].hash;
    }
    await client.query("update audit_chain_heads set sequence = $2, hash = $3 where chain_id = $1", [organizationId, rows.length, previous]);
    await client.query("alter table audit_events enable trigger user");
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

const EDIT = "update audit_events set action = 'members.nothing_happened' where organization_id = $1 and sequence = 2";

describe("a rewritten database", () => {
  let a: Awaited<ReturnType<typeof signUp>>;
  let path: string;
  const verify = async () => (await a.browser.post(`${path}/verify`)).body;
  const anchor = () => a.browser.post(`${path}/anchor`);
  const write = () => withContext(db, a, (tx) => recordAuditEvent(tx, {
    organizationId: a.organizationId, actorType: "system", action: "test.event", outcome: "success",
  }));
  const chainAlone = () => withContext(db, a, verifyAuditChain);
  beforeEach(async () => { a = await signUp(); path = `/orgs/${a.organizationId}/audit-events`; });

  it("passes the chain's own check but is caught by the external anchor", async () => {
    const { body: saved } = await anchor();
    expect(saved).toEqual({ sequence: 3, headHash: expect.stringMatching(/^\w{64}$/), anchoredAt: expect.any(String) });
    expect(await verify()).toMatchObject({ valid: true, anchor: { status: "matched", sequence: 3 } });

    await rewriteHistory(a.organizationId, EDIT);
    expect(await chainAlone()).toMatchObject({ valid: true }); // This is why the anchor exists.
    const result = await verify();
    expect(result).toEqual({
      valid: false, brokenAtSequence: 3, reason: "anchor_mismatch", expectedHash: saved.headHash,
      actualHash: expect.stringMatching(/^\w{64}$/), anchor: { status: "mismatch", sequence: 3, anchoredAt: saved.anchoredAt },
    });
    expect(await events(a.organizationId, "audit.chain_broken")).toEqual([
      expect.objectContaining({ severity: "critical", outcome: "failure", changes: result }),
    ]);
  });

  it("stays caught: later events and later anchor runs do not cover it up", async () => {
    quiet();
    const { body: saved } = await anchor();
    await rewriteHistory(a.organizationId, EDIT);
    for (let i = 0; i < 3; i++) await write();
    expect(await anchor()).toMatchObject({ status: 409, body: { error: { code: "anchor_mismatch" } } });
    expect((await anchors.anchorAll()).mismatch).toBeGreaterThan(0);
    expect(await anchorStore.latest(a.organizationId)).toMatchObject({ sequence: 3, headHash: saved.headHash });
    expect(await verify()).toMatchObject({ valid: false, reason: "anchor_mismatch" });
    const alarms = await events(a.organizationId, "audit.anchor_failed");
    expect(alarms.map((e) => [e.severity, e.actor_type])).toEqual([["critical", "user"], ["critical", "system"]]);
  });

  it.each([
    ["the newest events removed", "delete from audit_events where organization_id = $1 and sequence > 1", null],
    ["everything removed", "delete from audit_events where organization_id = $1", null],
    ["an early event removed", "delete from audit_events where organization_id = $1 and sequence = 1", expect.stringMatching(/^\w{64}$/)],
  ])("is caught with %s and the rest renumbered", async (_, change, actualHash) => {
    await anchor();
    await rewriteHistory(a.organizationId, change);
    expect(await chainAlone()).toMatchObject({ valid: true });
    expect(await verify()).toMatchObject({ valid: false, brokenAtSequence: expect.any(Number), reason: "anchor_mismatch", actualHash });
  });

  it("reports the exact event when the chain itself is broken as well", async () => {
    await anchor();
    await owner.query("alter table audit_events disable trigger user");
    await owner.query(EDIT, [a.organizationId]);
    await owner.query("alter table audit_events enable trigger user");
    expect(await verify()).toMatchObject({ valid: false, brokenAtSequence: 2, reason: "content_changed", anchor: { status: "matched" } });
  });

  it("does not claim a match when nothing is anchored or the store is down", async () => {
    quiet();
    expect((await verify()).anchor).toEqual({ status: "none" });
    const down: AnchorStore = { append: () => Promise.reject(new Error("down")), latest: () => Promise.reject(new Error("down")) };
    const audit = createAuditService({ db, anchors: createAnchorService({ db, store: down, key: anchorKey }) });
    const app = buildApp(0, { audit });
    const post = (route: string) => app.request(`/v1${path}/${route}`, {
      method: "POST", headers: { origin: "https://dashboard.example", "x-test-ip": "10.1.1.1", authorization: `Bearer ${a.browser.accessToken}` },
    });
    expect(await (await post("verify")).json()).toMatchObject({ valid: true, anchor: { status: "unavailable" } });
    expect((await post("anchor")).status).toBe(503);
  });

  it("refuses an anchor signed with another key, such as one the administrator planted", async () => {
    const { headHash } = await chainAlone() as { headHash: string };
    const store: AnchorStore = {
      append: async () => {},
      latest: async (chainId) => signAnchor(randomBytes(32), { chainId, sequence: 3, headHash, anchoredAt: new Date().toISOString() }),
    };
    const audit = createAuditService({ db, anchors: createAnchorService({ db, store, key: anchorKey }) });
    const claims = { userId: a.userId, sessionId: randomUUID(), organizationId: a.organizationId };
    expect(await audit.verify(claims, { ip: "10.0.0.1", userAgent: null, requestId: "t" })).toMatchObject({
      valid: false, reason: "anchor_untrusted", brokenAtSequence: null, anchor: { status: "untrusted" },
    });
  });
});

describe("the anchor job", () => {
  it("anchors every company and the no-company chain, and does nothing when nothing changed", async () => {
    const [a, b] = await Promise.all([signUp(), signUp()]);
    await a.browser.login("nobody@example.com", "wrong"); // Goes to the no-company chain.
    quiet();
    await anchors.anchorAll();
    for (const { organizationId } of [a, b]) {
      expect((await anchorStore.latest(organizationId))?.sequence).toBe((await events(organizationId)).length);
    }
    expect((await anchorStore.latest(NO_COMPANY))!.sequence).toBeGreaterThan(0);
    const again = await anchors.anchorAll();
    expect(again).toMatchObject({ anchored: 0, untrusted: 0, unavailable: 0 });
    expect(again.unchanged).toBeGreaterThan(2);
  });

  it("can run in several servers at once", async () => {
    const { organizationId } = await signUp();
    const results = await Promise.all(Array.from({ length: 5 }, () => anchors.anchor(organizationId)));
    for (const result of results) expect(["anchored", "unchanged"]).toContain(result.status);
  });

  it("is on demand only for those who may read the log, in their own company", async () => {
    const [a, b] = await Promise.all([signUp(), signUp()]);
    await a.browser.stepUp();
    const member = await joinCompany(a.browser, "member");
    expect((await member.browser.post(`/orgs/${a.organizationId}/audit-events/anchor`)).status).toBe(403);
    expect((await b.browser.post(`/orgs/${a.organizationId}/audit-events/anchor`)).status).toBe(404);
    expect(await anchorStore.latest(a.organizationId)).toBeUndefined();
  });
});

const chainId = randomUUID();
const make = (sequence: number, digit = "a", id = chainId) =>
  signAnchor(anchorKey, { chainId: id, sequence, headHash: digit.repeat(64), anchoredAt: new Date().toISOString() });

/** What every store must do. */
async function behaves(store: AnchorStore) {
  expect(await store.latest(chainId)).toBeUndefined();
  const [nine, ten] = [make(9), make(10)];
  await store.append(ten);
  await store.append(nine); // Late, as with two servers. It must not become the newest.
  await store.append(make(3, "c", randomUUID()));
  expect(await store.latest(chainId)).toEqual(ten);
  await store.append(make(10)); // The same event again.
  await expect(store.append(make(10, "b"))).rejects.toThrow(AnchorTampered);
  expect(await store.latest(chainId)).toEqual(ten);
}

describe("the file store", () => {
  const create = async () => {
    const path = join(await mkdtemp(join(tmpdir(), "anchor-")), "new", "anchors.log");
    return { path, store: createFileAnchorStore({ path, key: anchorKey }) };
  };

  it("keeps the newest anchor and never replaces one", async () => behaves((await create()).store));

  it("notices an edited, removed, moved, added or cut line", async () => {
    const { path, store } = await create();
    for (const sequence of [1, 2, 3]) await store.append(make(sequence));
    const good = await readFile(path, "utf8");
    const [one, two, three] = good.split("\n") as [string, string, string];
    for (const bad of [
      good.replace('"sequence":2', '"sequence":5'), `${one}\n${three}\n`, `${two}\n${one}\n${three}\n`,
      `${good}${three}\n`, `${good}${"0".repeat(64)} ${JSON.stringify(make(4))}\n`, good.slice(0, -5), `${good}x`,
    ]) {
      await writeFile(path, bad);
      await expect(store.latest(chainId)).rejects.toThrow(AnchorTampered);
      await expect(store.append(make(4))).rejects.toThrow(AnchorTampered);
    }
  });
});

describe("the webhook store", () => {
  /** A small append-only service that follows the contract. */
  function service() {
    const saved: ReturnType<typeof make>[] = [];
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === "POST") {
        const anchor = JSON.parse(init.body as string);
        if (saved.some((s) => s.chainId === anchor.chainId && s.sequence === anchor.sequence)) return new Response("", { status: 409 });
        saved.push(anchor);
        return new Response("", { status: 201 });
      }
      const found = saved.filter((s) => url.endsWith(`/${s.chainId}`)).sort((x, y) => y.sequence - x.sequence)[0];
      return found ? Response.json(found) : new Response("", { status: 404 });
    };
    return { calls, store: createWebhookAnchorStore({ url: "https://worm.example/anchors", token: "secret", fetch: fetch as never }) };
  }

  it("keeps the newest anchor, sends the token and follows no redirects", async () => {
    const { store, calls } = service();
    await behaves(store);
    for (const { init } of calls) {
      expect(init).toMatchObject({ redirect: "error", headers: { authorization: "Bearer secret" } });
    }
  });

  it("tells an outage from tampering", async () => {
    const answering = (response: () => Response) =>
      createWebhookAnchorStore({ url: "https://worm.example", token: "x", fetch: async () => response() });
    const outage = answering(() => new Response("", { status: 500 })).latest(chainId);
    await expect(outage).rejects.toThrow(/500/);
    await expect(outage).rejects.not.toThrow(AnchorTampered);
    for (const bad of [() => new Response("<html>"), () => Response.json({}), () => Response.json(make(1, "a", randomUUID()))]) {
      await expect(answering(bad).latest(chainId)).rejects.toThrow(AnchorTampered);
    }
  });
});

describe("the S3 store", () => {
  it("locks each anchor in COMPLIANCE mode, with a checksum, and never overwrites", async () => {
    const sent: { headers: Record<string, string>; path: string }[] = [];
    const client = new S3Client({
      region: "eu-west-1", credentials: { accessKeyId: "x", secretAccessKey: "x" },
      requestHandler: { handle: async (request: never) => { sent.push(request); return { response: { statusCode: 200, headers: {} } }; } } as never,
    });
    await createS3AnchorStore({ bucket: "some-bucket", retentionDays: 30, client }).append(make(7));
    const { headers, path } = sent[0]!;
    expect(path).toBe(`/anchors/${chainId}/999999999999992.json`);
    expect(headers).toMatchObject({ "if-none-match": "*", "x-amz-object-lock-mode": "COMPLIANCE" });
    expect(headers["x-amz-checksum-sha256"]).toBeTruthy();
    const days = (Date.parse(headers["x-amz-object-lock-retain-until-date"]!) - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(30, 1);
  });

  // Checks versions, conditional writes and delete markers. S3Mock ignores the lock itself, so that
  // needs a real bucket: docker run -p 9090:9090 adobe/s3mock, then TEST_S3_ENDPOINT=http://localhost:9090
  it.skipIf(!process.env.TEST_S3_ENDPOINT)("works against an S3 service", async () => {
    const client = new S3Client({
      endpoint: process.env.TEST_S3_ENDPOINT!, forcePathStyle: true, region: "us-east-1",
      credentials: { accessKeyId: "x", secretAccessKey: "x" },
    });
    const bucket = `anchors-${randomUUID()}`;
    await client.send(new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }));
    await client.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: "Enabled" } }));
    const store = createS3AnchorStore({ bucket, retentionDays: 1, client });
    await behaves(store);

    const Key = `anchors/${chainId}/999999999999989.json`;
    // Someone with write access overwrites the newest anchor with an older genuine one.
    await client.send(new PutObjectCommand({ Bucket: bucket, Key, Body: JSON.stringify(make(9)) }));
    await expect(store.latest(chainId)).rejects.toThrow(AnchorTampered);
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
    await expect(store.latest(chainId)).rejects.toThrow(AnchorTampered);
  });
});
