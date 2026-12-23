import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT, UnsecuredJWT } from "jose";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { lockSeconds } from "../src/auth/throttle.js";
import { loadConfig } from "../src/config.js";
import { verifyAuditChain } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { clientIp } from "../src/http/client-ip.js";
import {
  addMember, Browser, buildApp, events, jwtKey, mailTo, passTime, PASSWORD, randomEmail, randomIp, signUp, tokenFrom,
} from "./auth-helpers.js";
import { closeAll, db, owner } from "./helpers.js";

afterAll(closeAll);
let a: Awaited<ReturnType<typeof signUp>>;
beforeEach(async () => { a = await signUp(); });

describe("replay of a refresh token", () => {
  it("ends the whole session for thief and victim and writes a critical event to each company", async () => {
    const b = await signUp();
    await addMember(b.organizationId, a.userId);
    const thief = new Browser();
    thief.refreshToken = a.browser.refreshToken;

    expect((await a.browser.post("/auth/refresh")).status).toBe(200);
    expect((await thief.post("/auth/refresh")).status).toBe(401);
    expect((await a.browser.get("/auth/me")).status).toBe(401);
    expect((await a.browser.post("/auth/refresh")).status).toBe(401);

    for (const organizationId of [a.organizationId, b.organizationId]) {
      expect(await events(organizationId, "auth.refresh_token_reused")).toEqual([expect.objectContaining({
        severity: "critical", outcome: "denied", actor_type: "anonymous", target_id: a.userId, ip: thief.ip,
      })]);
      expect((await withContext(db, { organizationId }, verifyAuditChain)).valid).toBe(true);
    }
  });

  it("also catches the thief going first", async () => {
    const thief = new Browser();
    thief.refreshToken = a.browser.refreshToken;
    expect((await thief.post("/auth/refresh")).status).toBe(200);
    expect((await a.browser.post("/auth/refresh")).status).toBe(401);
    expect((await thief.get("/auth/me")).status).toBe(401);
  });

  it("leaves the user's other devices signed in", async () => {
    const phone = new Browser();
    await phone.login(a.email);
    const old = a.browser.refreshToken;
    await a.browser.post("/auth/refresh");
    a.browser.refreshToken = old;
    await a.browser.post("/auth/refresh");
    expect((await phone.get("/auth/me")).status).toBe(200);
  });
});

describe("password guessing", () => {
  const fail = async (email: string, times: number) => {
    for (let i = 0; i < times; i++) expect((await new Browser().login(email, "wrong")).status).toBe(401);
  };

  it("locks after five failures from any address, even for the right password", async () => {
    await fail(a.email, 5);
    const locked = await new Browser().login(a.email);
    expect(locked).toMatchObject({ status: 429, body: { error: { code: "too_many_attempts" } } });
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(55);
    expect(await events(a.organizationId, "auth.login_locked")).toEqual([
      expect.objectContaining({ severity: "warning", changes: { seconds: 60 } }),
    ]);
  });

  it("doubles the lock with each further failure, and does not extend it for blocked tries", async () => {
    expect([4, 5, 6, 7, 8, 9, 10, 99].map(lockSeconds)).toEqual([0, 60, 120, 240, 480, 900, 900, 900]);
    await fail(a.email, 5);
    await passTime(a.email, "61 seconds");
    await fail(a.email, 1);
    await passTime(a.email, "61 seconds");
    expect((await new Browser().login(a.email)).status).toBe(429);
    await passTime(a.email, "60 seconds");
    expect((await new Browser().login(a.email)).status).toBe(200);
    await fail(a.email, 4); // The success started the count again.
    expect((await new Browser().login(a.email)).status).toBe(200);
  });

  it("is not beaten by sending many guesses at the same moment", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => new Browser().login(a.email, "wrong")));
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(25);
  });

  it("stops one address trying many accounts, counting an IPv6 /64 as one address", async () => {
    const prefix = `2001:db8:${randomBytes(2).toString("hex")}:1`;
    await owner.query(
      "insert into login_attempts (email, ip, succeeded, failure_reason) select 'u' || n || '@example.com', ($1 || '::' || to_hex(n))::inet, false, 'unknown_email' from generate_series(1, 50) n",
      [prefix]);
    expect((await new Browser(`${prefix}:ffff::1`).login(a.email)).status).toBe(429);
    expect((await new Browser("2001:db8:0:2::1").login(a.email)).status).toBe(200);
  });

  it("lets the real user back in with a password reset during a lock", async () => {
    await fail(a.email, 5);
    await new Browser().post("/auth/password/forgot", { email: a.email });
    const password = "a brand new long password";
    await new Browser().post("/auth/password/reset", { token: tokenFrom(mailTo(a.email).at(-1)), password });
    expect((await new Browser().login(a.email, password)).status).toBe(200);
  });

  it("limits sign-ups and reset emails", async () => {
    const browser = new Browser();
    const signUps = [];
    for (let i = 0; i < 11; i++) {
      signUps.push((await browser.post("/auth/register", {
        email: randomEmail(), name: "A", password: PASSWORD, organizationName: "A",
      })).status);
    }
    expect(signUps).toEqual([...Array(10).fill(202), 429]);
    const resets = [];
    for (let i = 0; i < 6; i++) resets.push((await new Browser().post("/auth/password/forgot", { email: a.email })).status);
    expect(resets).toEqual([...Array(5).fill(202), 429]);
  });
});

describe("finding out who has an account", () => {
  const same = (x: Awaited<ReturnType<Browser["post"]>>, y: typeof x) => {
    const visible = ({ status, body, headers }: typeof x) =>
      ({ status, body, headers: [...headers].filter(([name]) => name !== "x-request-id") });
    expect(visible(x)).toEqual(visible(y));
  };

  it("gives identical answers for unknown, wrong password and disabled", async () => {
    const disabled = await signUp();
    await owner.query("update users set status = 'disabled' where id = $1", [disabled.userId]);
    const unknown = await new Browser().login(randomEmail(), "wrong");
    same(unknown, await new Browser().login(a.email, "wrong"));
    same(unknown, await new Browser().login(disabled.email));
  });

  it("locks unknown emails the same way", async () => {
    const unknown = randomEmail();
    for (let i = 0; i < 5; i++) await new Browser().login(unknown, "wrong");
    expect((await new Browser().login(unknown, "wrong")).status).toBe(429);
  });

  it("gives identical answers for sign-up and password reset", async () => {
    const form = { name: "A", password: PASSWORD, organizationName: "A" };
    same(await new Browser().post("/auth/register", { ...form, email: randomEmail() }),
      await new Browser().post("/auth/register", { ...form, email: a.email }));
    expect(mailTo(a.email).at(-1)!.subject).toBe("You already have an account");
    same(await new Browser().post("/auth/password/forgot", { email: randomEmail() }),
      await new Browser().post("/auth/password/forgot", { email: a.email }));
  });

  it("takes as long for an unknown email as for a wrong password", async () => {
    const median = async (target: ReturnType<typeof buildApp>, email: () => string) => {
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const address = email();
        const start = performance.now();
        await new Browser(randomIp(), target).login(address, "wrong");
        times.push(performance.now() - start);
        await owner.query("delete from login_attempts where email = $1", [address]);
      }
      return times.sort((x, y) => x - y)[4]!;
    };
    // Without the floor: the same hashing work is done either way.
    const bare = buildApp(0);
    expect(await median(bare, randomEmail)).toBeGreaterThan((await median(bare, () => a.email)) * 0.6);
    // With the floor: the remaining difference disappears.
    const real = buildApp(400);
    const [unknown, known] = [await median(real, randomEmail), await median(real, () => a.email)];
    expect(Math.min(unknown, known)).toBeGreaterThan(395);
    expect(Math.abs(unknown - known)).toBeLessThan(15);
  }, 30_000);
});

describe("using a token in the wrong company", () => {
  it("is refused as if the company did not exist, and recorded", async () => {
    const b = await signUp();
    const path = `/orgs/${b.organizationId}/me/permissions`;
    const denied = await a.browser.get(path);
    expect(denied.status).toBe(404);
    expect((await a.browser.get(`/orgs/${randomUUID()}/me/permissions`)).body).toEqual(denied.body);
    expect((await events(a.organizationId, "access.denied"))[0]).toMatchObject({
      severity: "warning", actor_user_id: a.userId, target_id: b.organizationId,
    });
    expect(await events(b.organizationId, "access.denied")).toEqual([]);
  });

  it("is refused even for a member of both companies until they switch", async () => {
    const b = await signUp();
    await addMember(b.organizationId, a.userId);
    const tokenForA = a.browser.accessToken;
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).status).toBe(404);
    await a.browser.post("/auth/switch-organization", { organizationId: b.organizationId });
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).status).toBe(200);
    expect((await a.browser.get(`/orgs/${a.organizationId}/me/permissions`)).status).toBe(404);
    a.browser.accessToken = tokenForA;
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).status).toBe(404);
  });

  it("cannot switch to a company the user does not belong to", async () => {
    const b = await signUp();
    expect((await a.browser.post("/auth/switch-organization", { organizationId: b.organizationId })).status).toBe(404);
    expect(await events(a.organizationId, "access.denied")).toHaveLength(1);
    expect((await a.browser.post("/auth/refresh")).body.organizationId).toBe(a.organizationId);
  });

  it("stops working the moment a member is suspended, and refresh does not bring it back", async () => {
    const b = await signUp();
    await addMember(b.organizationId, a.userId);
    await a.browser.post("/auth/switch-organization", { organizationId: b.organizationId });
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).status).toBe(200);
    await owner.query("update memberships set status = 'suspended' where user_id = $1 and organization_id = $2", [a.userId, b.organizationId]);
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).status).toBe(404);
    expect((await a.browser.post("/auth/refresh")).body.organizationId).toBeNull();
  });
});

describe("forged access tokens", () => {
  const claims = async () => {
    const [, payload] = a.browser.accessToken.split(".");
    return JSON.parse(Buffer.from(payload!, "base64url").toString()) as Record<string, unknown>;
  };
  const sign = (payload: Record<string, unknown>, key: Uint8Array = jwtKey, typ = "at+jwt") =>
    new SignJWT(payload).setProtectedHeader({ alg: "HS256", typ }).sign(key);
  const statusWith = async (accessToken: string) => {
    a.browser.accessToken = accessToken;
    return (await a.browser.get("/auth/me")).status;
  };

  it("accepts the real shape, so the refusals below mean something", async () => {
    expect(await statusWith(await sign(await claims()))).toBe(200);
  });

  it("rejects another key, no signature, wrong type, audience, expiry and session", async () => {
    const real = await claims();
    const { exp: _, ...eternal } = real;
    const other = await signUp();
    const forged = [
      await sign(real, randomBytes(32)),
      new UnsecuredJWT(real).encode(),
      await sign(real, jwtKey, "JWT"),
      await sign({ ...real, aud: "another-api" }),
      await sign({ ...real, exp: Math.floor(Date.now() / 1000) - 1 }),
      await sign(eternal),
      await sign({ ...real, sub: other.userId }),
      a.browser.accessToken.replace(/\.[^.]+\./, `.${Buffer.from(JSON.stringify({ ...real, org: other.organizationId })).toString("base64url")}.`),
      a.browser.refreshToken,
      "",
    ];
    for (const accessToken of forged) expect(await statusWith(accessToken)).toBe(401);
  });
});

describe("requests from other sites", () => {
  it.each(["https://evil.example", "null", ""])("refuses origin %j and leaves the session alone", async (origin) => {
    for (const path of ["/auth/refresh", "/auth/logout", "/auth/login"]) {
      expect((await a.browser.post(path, {}, { origin })).status).toBe(403);
    }
    expect((await a.browser.post("/auth/refresh")).status).toBe(200);
  });
});

describe("caller address", () => {
  it("cannot be faked through X-Forwarded-For", () => {
    expect(clientIp("198.51.100.1", "1.1.1.1", 0)).toBe("198.51.100.1");
    expect(clientIp("10.0.0.1", "1.1.1.1, 198.51.100.1", 1)).toBe("198.51.100.1");
    expect(clientIp("10.0.0.1", "garbage", 1)).toBe("10.0.0.1");
    expect(clientIp("::ffff:198.51.100.1", undefined, 0)).toBe("198.51.100.1");
  });
});

describe("configuration", () => {
  const env = { DATABASE_URL: "x", JWT_SECRET: randomBytes(32).toString("base64"), APP_ORIGIN: "https://a.example" };
  it("refuses weak keys and plain http", () => {
    expect(loadConfig(env).PORT).toBe(3000);
    expect(() => loadConfig({ ...env, JWT_SECRET: "short" })).toThrow(/32 random bytes/);
    expect(() => loadConfig({ ...env, APP_ORIGIN: "http://a.example" })).toThrow(/https/);
    expect(() => loadConfig({ ...env, APP_ORIGIN: "https://a.example/app" })).toThrow(/origin/);
  });
});
