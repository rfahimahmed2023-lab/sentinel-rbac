import { afterAll, describe, expect, it } from "vitest";
import { verifyAuditChain } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { PERMISSIONS } from "../src/db/permissions.js";
import { addMember, app, Browser, events, mailTo, ORIGIN, PASSWORD, randomEmail, signUp, tokenFrom } from "./auth-helpers.js";
import { closeAll, db, owner } from "./helpers.js";

afterAll(closeAll);

describe("sign-up", () => {
  it("creates the user, company and Owner role, and signs in once the email is confirmed", async () => {
    const { email, browser, userId, organizationId } = await signUp("Größe & Söhne");
    const { rows } = await owner.query("select * from users where id = $1", [userId]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    const me = await browser.get("/auth/me");
    expect(me.body).toMatchObject({ user: { id: userId, email }, activeOrganizationId: organizationId });
    expect(me.body.organizations).toEqual([
      { id: organizationId, name: "Größe & Söhne", slug: expect.stringMatching(/^gro-e-so-hne-[0-9a-f]{8}$/) },
    ]);
    const permissions = await browser.get(`/orgs/${organizationId}/me/permissions`);
    expect(permissions.body.permissions).toEqual([...PERMISSIONS].sort());
  });

  it("refuses sign-in before the email is confirmed and sends a new link", async () => {
    const email = randomEmail();
    const browser = new Browser();
    await browser.post("/auth/register", { email, name: "A", password: PASSWORD, organizationName: "A" });
    expect(await browser.login(email)).toMatchObject({ status: 403, body: { error: { code: "email_not_verified" } } });
    const [first, second] = mailTo(email).map(tokenFrom);
    expect((await browser.post("/auth/verify-email", { token: first, password: PASSWORD })).status).toBe(400);
    expect((await browser.post("/auth/verify-email", { token: second, password: PASSWORD })).status).toBe(200);
    expect((await browser.post("/auth/verify-email", { token: second, password: PASSWORD })).status).toBe(400);
  });

  it("does not confirm an address for someone who lacks the password", async () => {
    const victim = randomEmail();
    await new Browser().post("/auth/register", { email: victim, name: "X", password: "Attacker's own password 1", organizationName: "X" });
    const token = tokenFrom(mailTo(victim)[0]);
    expect((await new Browser().post("/auth/verify-email", { token, password: PASSWORD })).status).toBe(401);
    expect((await new Browser().login(victim, "Attacker's own password 1")).status).toBe(403);
  });

  it.each([
    ["a short password", { password: "Fourteen chars" }],
    ["a password that is too long", { password: `Aa1!${"x".repeat(125)}` }],
    ["a password without an uppercase letter", { password: "correct-horse7-battery" }],
    ["a password without a lowercase letter", { password: "CORRECT-HORSE7-BATTERY" }],
    ["a password without a number", { password: "Correct-Horse-Battery" }],
    ["a password without a special character", { password: "CorrectHorse7Battery" }],
    ["accented letters as the special character", { password: "CorrectHorse7Batt\u00e9ry" }],
    ["a bad email", { email: "nope" }],
    ["control characters", { name: "a\u0000b" }],
    ["a missing company", { organizationName: "  " }],
  ])("rejects %s", async (_, change) => {
    const valid = { email: randomEmail(), name: "A", password: PASSWORD, organizationName: "A" };
    expect(await new Browser().post("/auth/register", { ...valid, ...change })).toMatchObject({
      status: 400, body: { error: { code: "invalid_request" } },
    });
  });
});

describe("sessions", () => {
  it("keeps the refresh token in a locked-down cookie and out of the body", async () => {
    const { browser, email } = await signUp();
    const login = await browser.login(email.toUpperCase());
    expect(Object.keys(login.body).sort()).toEqual(["accessToken", "expiresIn", "organizationId"]);
    expect(login.body.expiresIn).toBe(900);
    for (const part of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/v1/auth"]) expect(browser.setCookie).toContain(part);
    expect(login.headers.get("cache-control")).toBe("no-store");
  });

  it("refreshes, and the new access token works", async () => {
    const { browser } = await signUp();
    const before = browser.refreshToken;
    expect((await browser.post("/auth/refresh")).status).toBe(200);
    expect(browser.refreshToken).not.toBe(before);
    expect((await browser.get("/auth/me")).status).toBe(200);
  });

  it("signs out at once: neither token works afterwards", async () => {
    const { browser } = await signUp();
    const { accessToken, refreshToken } = browser;
    expect((await browser.post("/auth/logout")).status).toBe(204);
    expect(browser.refreshToken).toBe("");
    Object.assign(browser, { accessToken, refreshToken });
    expect((await browser.get("/auth/me")).status).toBe(401);
    expect((await browser.post("/auth/refresh")).status).toBe(401);
    expect((await browser.post("/auth/logout")).status).toBe(204);
  });

  it("lists and ends own devices, but not another user's", async () => {
    const a = await signUp();
    const phone = new Browser();
    await phone.login(a.email);
    const { sessions } = (await a.browser.get("/auth/sessions")).body;
    expect(sessions).toHaveLength(2);
    const other = sessions.find((s: { current: boolean }) => !s.current);
    const stranger = await signUp();
    expect((await stranger.browser.send("DELETE", `/auth/sessions/${other.id}`)).status).toBe(404);
    expect((await phone.get("/auth/me")).status).toBe(200);
    expect((await a.browser.send("DELETE", `/auth/sessions/${other.id}`)).status).toBe(204);
    expect((await phone.get("/auth/me")).status).toBe(401);
  });

  it("cuts off a disabled user immediately", async () => {
    const { browser, userId } = await signUp();
    await owner.query("update users set status = 'disabled' where id = $1", [userId]);
    expect((await browser.get("/auth/me")).status).toBe(401);
    expect((await browser.post("/auth/refresh")).status).toBe(401);
  });
});

describe("password reset", () => {
  it("changes the password, ends every session and works once", async () => {
    const { browser, email } = await signUp();
    await new Browser().post("/auth/password/forgot", { email });
    const token = tokenFrom(mailTo(email).at(-1));
    const password = "A brand new long password 2";
    expect((await new Browser().post("/auth/password/reset", { token, password })).status).toBe(204);
    expect((await browser.get("/auth/me")).status).toBe(401);
    expect((await new Browser().login(email)).status).toBe(401);
    expect((await new Browser().login(email, password)).status).toBe(200);
    expect((await new Browser().post("/auth/password/reset", { token, password })).status).toBe(400);
  });

  it("does not accept an email confirmation link as a reset link, or an expired one", async () => {
    const email = randomEmail();
    await new Browser().post("/auth/register", { email, name: "A", password: PASSWORD, organizationName: "A" });
    const confirmation = tokenFrom(mailTo(email)[0]);
    expect((await new Browser().post("/auth/password/reset", { token: confirmation, password: PASSWORD })).status).toBe(400);
    await new Browser().post("/auth/password/forgot", { email });
    await owner.query("update user_tokens set expires_at = now() where user_id = (select id from users where email = $1)", [email]);
    const token = tokenFrom(mailTo(email).at(-1));
    expect((await new Browser().post("/auth/password/reset", { token, password: PASSWORD })).status).toBe(400);
  });
});

describe("company switch", () => {
  it("issues a token for the other company and remembers it on refresh and next sign-in", async () => {
    const a = await signUp("A");
    const b = await signUp("B");
    await addMember(b.organizationId, a.userId);
    expect((await a.browser.post("/auth/switch-organization", { organizationId: b.organizationId })).status).toBe(200);
    expect((await a.browser.get(`/orgs/${b.organizationId}/me/permissions`)).body).toEqual({ permissions: [] });
    expect((await a.browser.post("/auth/refresh")).body.organizationId).toBe(b.organizationId);
    expect((await new Browser().login(a.email)).body.organizationId).toBe(b.organizationId);
  });
});

describe("audit trail", () => {
  it("records every auth event in the company's chain, and the chain verifies", async () => {
    const a = await signUp("A");
    const b = await signUp("B");
    await addMember(b.organizationId, a.userId);
    await new Browser().login(a.email, "wrong");
    await a.browser.login(a.email);
    await a.browser.post("/auth/refresh");
    await a.browser.post("/auth/switch-organization", { organizationId: b.organizationId });
    await a.browser.post("/auth/logout");

    const inA = await events(a.organizationId);
    expect(inA.map((e) => e.action)).toEqual([
      "auth.registered", "auth.email_verified", "auth.login_succeeded", "auth.login_failed", "auth.login_succeeded",
      "auth.token_refreshed",
    ]);
    expect((await events(b.organizationId)).map((e) => e.action).slice(3)).toEqual([
      "auth.login_failed", "auth.organization_switched", "auth.logged_out",
    ]);
    expect(inA[3]).toMatchObject({ outcome: "failure", actor_type: "anonymous", target_id: a.userId });
    expect(inA[5]).toMatchObject({ actor_type: "user", actor_user_id: a.userId, ip: a.browser.ip, session_id: expect.any(String) });
    for (const { organizationId } of [a, b]) {
      expect((await withContext(db, { organizationId }, verifyAuditChain)).valid).toBe(true);
    }
    expect((await withContext(db, {}, verifyAuditChain)).valid).toBe(true);
  });

  it("never contains a password, token or unknown email", async () => {
    const { browser, email } = await signUp();
    const typed = randomEmail();
    await browser.login(typed, "typed-secret-value");
    await browser.post("/auth/refresh");
    const { rows } = await owner.query("select string_agg(e::text, ' ') as all from audit_events e");
    for (const secret of [PASSWORD, "typed-secret-value", typed, browser.refreshToken, browser.accessToken, tokenFrom(mailTo(email)[0])]) {
      expect(rows[0].all).not.toContain(secret);
    }
  });
});

it("allows the dashboard's origin, and only that one, to read responses", async () => {
  const preflight = (origin: string) => app.request("/v1/auth/login", {
    method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" },
  });
  expect((await preflight(ORIGIN)).headers.get("access-control-allow-origin")).toBe(ORIGIN);
  expect((await preflight("https://evil.example")).headers.get("access-control-allow-origin")).not.toBe("https://evil.example");
});
