import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createLeakCheck } from "../src/auth/leaked-passwords.js";
import { hashPassword } from "../src/auth/password.js";
import { loadConfig } from "../src/config.js";
import { cleanUp } from "../src/jobs.js";
import { createResendMailer } from "../src/mail/resend.js";
import { createSmtpMailer } from "../src/mail/smtp.js";
import {
  app, Browser, buildApp, events, LEAKED_PASSWORD, mailTo, ORIGIN, PASSWORD, passTime, randomEmail, roleId, signUp, tokenFrom,
} from "./auth-helpers.js";
import { closeAll, db, errorCode, owner, RLS_OR_PRIVILEGE } from "./helpers.js";

afterAll(closeAll);
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
const refused = { status: 400, body: { error: { code: "password_leaked" } } };

describe("the leaked-password lookup", () => {
  const password = "Correct-Horse7-Battery-Staple";
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  const answering = (text: string, status = 200) => {
    const calls: [string, RequestInit][] = [];
    const fetch = async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response(text, { status }); };
    return { calls, check: createLeakCheck({ fetch: fetch as never }) };
  };

  it("sends the first 5 characters of the hash and nothing else about the password", async () => {
    const { calls, check } = answering(`${"0".repeat(35)}:3\r\n${hash.slice(5)}:12\r\n`);
    expect(await check(password)).toBe("leaked");
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(init.headers).toMatchObject({ "Add-Padding": "true" });
    const sent = JSON.stringify([url, init.headers, init.body ?? null]).toUpperCase();
    for (const secret of [password.toUpperCase(), hash, hash.slice(5), hash.slice(0, 6)]) expect(sent).not.toContain(secret);
  });

  it("ignores padding and passwords that are not listed", async () => {
    expect(await answering(`${hash.slice(5)}:0\r\n`).check(password)).toBe("clear");
    expect(await answering(`${"0".repeat(35)}:3\r\n`).check(password)).toBe("clear");
  });

  it("says unknown when the service fails, is slow or refuses", async () => {
    quiet();
    expect(await answering("", 503).check(password)).toBe("unknown");
    expect(await createLeakCheck({ fetch: () => Promise.reject(new Error("offline")) })(password)).toBe("unknown");
    const never = ((_: string, { signal }: RequestInit) =>
      new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)))) as never;
    const start = Date.now();
    expect(await createLeakCheck({ fetch: never, timeoutMs: 50 })(password)).toBe("unknown");
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("leaked passwords", () => {
  const register = (email: string, target = app) => new Browser(undefined, target).post("/auth/register", {
    email, name: "A", password: LEAKED_PASSWORD, organizationName: "A",
  });

  it("are refused at sign-up, with the same answer for a taken email, and create nothing", async () => {
    const [email, taken] = [randomEmail(), (await signUp()).email];
    const answers = [await register(email), await register(taken)];
    expect(answers[0]).toMatchObject(refused);
    expect(answers[1]!.body).toEqual(answers[0]!.body);
    expect(mailTo(email)).toEqual([]);
    expect((await owner.query("select 1 from users where email = $1", [email])).rowCount).toBe(0);
  });

  it("are refused by a reset link, which still works afterwards", async () => {
    const { email } = await signUp();
    await new Browser().post("/auth/password/forgot", { email });
    const token = tokenFrom(mailTo(email).at(-1));
    expect(await new Browser().post("/auth/password/reset", { token, password: LEAKED_PASSWORD })).toMatchObject(refused);
    expect((await new Browser().post("/auth/password/reset", { token, password: "A brand new long password 2" })).status).toBe(204);
  });

  it("are refused when joining by invitation", async () => {
    const { browser, organizationId } = await signUp();
    await browser.stepUp();
    const email = randomEmail();
    await browser.post(`/orgs/${organizationId}/invitations`, { email, roleId: await roleId(organizationId, "member") });
    const token = tokenFrom(mailTo(email)[0]);
    const joining = (password: string) => new Browser().post("/auth/invitations/register", { token, name: "N", password });
    expect(await joining(LEAKED_PASSWORD)).toMatchObject(refused);
    expect((await joining(PASSWORD)).status).toBe(201);
  });

  it("are let through while the service is down, and the audit log says so", async () => {
    const { createAuthService } = await import("../src/auth/service.js");
    const auth = createAuthService({
      db, jwtKey: randomBytes(32), appOrigin: ORIGIN, mailer: { send: async () => {} }, isLeaked: async () => "unknown", minimumResponseMs: 0,
    });
    const email = randomEmail();
    expect((await register(email, buildApp(0, { auth }))).status).toBe(202);
    const { rows } = await owner.query(
      "select e.changes from audit_events e join users u on u.id = e.actor_user_id where u.email = $1 and action = 'auth.registered'", [email]);
    expect(rows).toEqual([{ changes: { leak_check: "unknown" } }]);
  });
});

describe("the five password rules", () => {
  const weak: [string, string][] = [
    ["Heimdall!2026", "15 characters"], ["heimdall!demo2026", "uppercase"], ["HEIMDALL!DEMO2026", "lowercase"],
    ["Heimdall!Demo-Password", "number"], ["HeimdallDemo2026", "special character"],
  ];

  it("apply to sign-up, invitations, reset links and changes, and each answer names the missing one", async () => {
    const { browser } = await signUp();
    const token = "x".repeat(43);
    for (const [password, missing] of weak) {
      for (const answer of [
        await new Browser().post("/auth/register", { email: randomEmail(), name: "A", password, organizationName: "A" }),
        await new Browser().post("/auth/invitations/register", { token, name: "X", password }),
        await new Browser().post("/auth/password/reset", { token, password }),
        await browser.post("/auth/password/change", { currentPassword: PASSWORD, newPassword: password }),
      ]) {
        expect(answer).toMatchObject({ status: 400, body: { error: { code: "invalid_request", message: expect.stringContaining(missing) } } });
      }
    }
  });

  it("do not lock out a person whose password is older than them", async () => {
    const { email } = await signUp();
    await owner.query("update users set password_hash = $1 where email = $2", [await hashPassword("only lowercase words"), email]);
    expect((await new Browser().login(email, "only lowercase words")).status).toBe(200);
  });
});

describe("changing a password", () => {
  const next = "A different long password 4";

  it("needs the current one, refuses a leaked one, and signs out only the other devices", async () => {
    const { browser, email, organizationId } = await signUp();
    const phone = new Browser();
    await phone.login(email);
    const change = (currentPassword: string, newPassword: string) => browser.post("/auth/password/change", { currentPassword, newPassword });
    expect(await change("wrong", next)).toMatchObject({ status: 403, body: { error: { code: "wrong_password" } } });
    expect(await change(PASSWORD, LEAKED_PASSWORD)).toMatchObject(refused);
    expect((await change(PASSWORD, "too short")).status).toBe(400);
    expect((await phone.get("/auth/me")).status).toBe(200);

    expect((await change(PASSWORD, next)).status).toBe(204);
    expect((await browser.get("/auth/me")).status).toBe(200);
    expect((await phone.get("/auth/me")).status).toBe(401);
    expect((await phone.post("/auth/refresh")).status).toBe(401);
    expect((await new Browser().login(email)).status).toBe(401);
    expect((await new Browser().login(email, next)).status).toBe(200);
    expect(mailTo(email).at(-1)!.subject).toBe("Your password was changed");
    expect(await events(organizationId, "auth.password_changed")).toEqual([
      expect.objectContaining({ severity: "warning", changes: { leak_check: "clear" } }),
    ]);
    expect(await events(organizationId, "auth.password_change_failed")).toHaveLength(1);
  });

  it("cannot be used to guess the password with a stolen access token", async () => {
    const { browser, email } = await signUp();
    await passTime(email, "1 hour");
    const guess = (currentPassword: string) => browser.post("/auth/password/change", { currentPassword, newPassword: next });
    for (let i = 0; i < 5; i++) expect((await guess("wrong")).status).toBe(403);
    expect((await guess(PASSWORD)).status).toBe(429);
  });
});

describe("response headers", () => {
  const LOCKED = {
    "content-security-policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-resource-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "cache-control": "no-store",
  };

  it("are on every kind of answer, errors included, and name no software", async () => {
    quiet();
    const broken = buildApp(0, { clientIp: () => { throw new Error("secret detail"); } });
    const answers = {
      200: await app.request("/health"),
      401: await app.request("/v1/auth/me"),
      404: await app.request("/nothing"),
      403: await app.request("/v1/auth/login", { method: "POST" }),
      500: await broken.request("/v1/auth/me"),
    };
    for (const [status, response] of Object.entries(answers)) {
      expect(response.status).toBe(Number(status));
      const headers = Object.fromEntries(response.headers);
      expect({ status, ...headers }).toMatchObject({ status, ...LOCKED });
      for (const name of ["server", "x-powered-by"]) expect(headers).not.toHaveProperty(name);
      expect(await response.text()).not.toMatch(/secret detail|hono|node|postgres|\bat /i);
    }
  });

  it("leave out HSTS on plain http, for local development", async () => {
    const response = await buildApp(0, { appOrigin: "http://localhost:5173" }).request("/health");
    expect(response.headers.get("strict-transport-security")).toBeNull();
  });
});

describe("other websites", () => {
  const FOREIGN = [
    "https://evil.example", "http://dashboard.example", "https://dashboard.example.evil.example", "https://evil-dashboard.example",
    "https://dashboard.example:8443", "null",
  ];

  it("get no permission to read answers or send requests", async () => {
    for (const origin of FOREIGN) {
      const preflight = await app.request("/v1/auth/login", {
        method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" },
      });
      const read = await app.request("/health", { headers: { origin } });
      for (const response of [preflight, read]) expect([origin, response.headers.get("access-control-allow-origin")]).toEqual([origin, null]);
    }
  });

  it("while the dashboard gets exactly the methods and headers it needs", async () => {
    const { headers } = await app.request("/v1/auth/login", {
      method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "x-anything" },
    });
    expect(headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(headers.get("access-control-allow-credentials")).toBe("true");
    expect(headers.get("access-control-allow-headers")).toBe("Authorization,Content-Type,X-Step-Up-Token,X-Biometric-Token");
    expect(headers.get("access-control-allow-methods")).toBe("GET,POST,PUT,PATCH,DELETE");
    expect(headers.get("vary")).toMatch(/origin/i);
  });

  it("cannot use a visitor's refresh cookie", async () => {
    const { browser } = await signUp();
    for (const origin of [...FOREIGN, ""]) {
      expect(await browser.post("/auth/refresh", undefined, { origin })).toMatchObject({ status: 403, body: { error: { code: "wrong_origin" } } });
      expect((await browser.post("/auth/logout", undefined, { origin })).status).toBe(403);
    }
    expect((await browser.post("/auth/refresh")).status).toBe(200);
  });

  it("cannot send JSON disguised as a form or text", async () => {
    const { browser, email } = await signUp();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "", "text/plain; application/json"]) {
      expect(await browser.post("/auth/login", { email, password: PASSWORD }, { "content-type": type }))
        .toMatchObject({ status: 415, body: { error: { code: "json_required" } } });
    }
    expect((await browser.post("/auth/login", { email, password: PASSWORD }, { "content-type": "application/json; charset=utf-8" })).status).toBe(200);
  });
});

describe("the refresh cookie", () => {
  it("is locked down on https and still usable on localhost", async () => {
    const { browser, email } = await signUp();
    await browser.login(email);
    expect(browser.setCookie).toMatch(/^__Secure-sentinel_refresh=[\w-]{43}; Max-Age=86400; Path=\/v1\/auth; HttpOnly; Secure; SameSite=Strict$/);

    const origin = "http://localhost:5173";
    const local = new Browser(undefined, buildApp(0, { appOrigin: origin }));
    await local.post("/auth/login", { email, password: PASSWORD }, { origin });
    expect(local.setCookie).toMatch(/^sentinel_refresh=[^;]+; Max-Age=86400; Path=\/v1\/auth; HttpOnly; SameSite=Strict$/);
  });
});

describe("large requests", () => {
  it("are refused, with or without a declared length", async () => {
    const headers = { origin: ORIGIN, "content-type": "application/json", "x-test-ip": "10.0.0.1" };
    const text = JSON.stringify({ email: "a@example.com", password: "x".repeat(17_000) });
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); },
    });
    for (const request of [
      { method: "POST", headers: { ...headers, "content-length": String(text.length) }, body: text },
      { method: "POST", headers, body: stream, duplex: "half" },
    ]) {
      const response = await app.request("/v1/auth/login", request as RequestInit);
      expect([response.status, ((await response.json()) as { error: { code: string } }).error.code]).toEqual([413, "too_large"]);
    }
  });
});

describe("GET /health", () => {
  it("says only whether the service works", async () => {
    const good = await app.request("/health");
    expect([good.status, await good.text()]).toEqual([200, '{"status":"ok"}']);
    const bad = await buildApp(0, { ping: () => Promise.reject(new Error("password authentication failed for sentinel_app")) }).request("/health");
    expect([bad.status, await bad.text()]).toEqual([503, '{"status":"unavailable"}']);
  });

  it("answers within a few seconds when the database hangs", async () => {
    const start = Date.now();
    expect((await buildApp(0, { ping: () => new Promise(() => {}) }).request("/health")).status).toBe(503);
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

describe("clean-up", () => {
  it("removes old sign-in data and keeps everything recent, live or audited", async () => {
    const { userId, organizationId, browser, email } = await signUp();
    const session = async (age: string, revoked: boolean) => (await owner.query(
      `insert into sessions (user_id, created_at, expires_at, revoked_at, revoked_reason)
       values ($1, now() - $2::interval - interval '1 day', now() - $2::interval, case when $3 then now() - $2::interval end, case when $3 then 'logout' end)
       returning id`, [userId, age, revoked])).rows[0].id as string;
    const old = [await session("31 days", true), await session("31 days", false)];
    const recent = [await session("29 days", true), await session("29 days", false)];
    await owner.query(
      "insert into refresh_tokens (session_id, token_hash, expires_at) select s, sha256(s::text::bytea), now() from unnest($1::uuid[]) s", [[...old, ...recent]]);
    const attempt = (age: string) => owner.query(
      "insert into login_attempts (email, ip, succeeded, failure_reason, created_at) values ($1, '10.0.0.1', false, 'x', now() - $2::interval)", [email, age]);
    await attempt("31 days");
    await attempt("29 days");
    const key = randomUUID();
    await owner.query("insert into rate_limits values ($1, 1, now() - interval '2 hours'), ($2, 1, now() + interval '1 minute')", [`old:${key}`, `new:${key}`]);
    const before = await events(organizationId);

    const removed = await cleanUp(db);
    expect(removed).toMatchObject({ login_attempts: 1, sessions: 2 });
    expect(removed.rate_limits).toBeGreaterThan(0);
    const ids = async (query: string, value: unknown) => (await owner.query(query, [value])).rows.map((row) => row.id);
    expect((await ids("select id from sessions where id = any($1)", [...old, ...recent])).sort()).toEqual([...recent].sort());
    expect(await ids("select session_id as id from refresh_tokens where session_id = any($1)", old)).toEqual([]);
    expect(await ids("select key as id from rate_limits where key like '%' || $1", key)).toEqual([`new:${key}`]);
    expect(await events(organizationId)).toEqual(before);
    expect((await browser.get("/auth/me")).status).toBe(200);
    expect(await cleanUp(db)).toEqual({ login_attempts: 0, sessions: 0, user_tokens: 0, rate_limits: 0 });
  });

  it("does not let the app delete sign-in data directly", async () => {
    for (const table of ["login_attempts", "sessions", "rate_limits", "user_tokens"]) {
      expect(await errorCode(db.execute(sql.raw(`delete from ${table}`)))).toBe(RLS_OR_PRIVILEGE);
    }
  });
});

describe("email", () => {
  const mail = { to: "ann@example.com", subject: "Größe", text: "Open https://a.example/x#token=abc" };

  it("goes out through Resend, and an error does not repeat the address", async () => {
    const calls: [string, RequestInit][] = [];
    const sender = (status: number) => createResendMailer({
      apiKey: "key", from: "S <s@example.com>",
      fetch: (async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response(mail.to, { status }); }) as never,
    });
    await sender(200).send(mail);
    expect(calls[0]![0]).toBe("https://api.resend.com/emails");
    expect(calls[0]![1].headers).toMatchObject({ authorization: "Bearer key" });
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({ from: "S <s@example.com>", to: [mail.to], subject: mail.subject, text: mail.text });
    await sender(200).send({ ...mail, html: "<p>Hi</p>" });
    expect(JSON.parse(calls[1]![1].body as string)).toMatchObject({ text: mail.text, html: "<p>Hi</p>" });
    await expect(sender(422).send(mail)).rejects.toThrow(/^Resend answered 422\.$/);
  });

  it("goes out through SMTP", async () => {
    const received: string[] = [];
    const server = createServer((socket: Socket) => {
      let inData = false;
      socket.write("220 test\r\n");
      socket.on("data", (chunk) => {
        const text = chunk.toString();
        received.push(text);
        if (inData) { if (text.endsWith("\r\n.\r\n")) { inData = false; socket.write("250 ok\r\n"); } return; }
        if (text.startsWith("DATA")) { inData = true; socket.write("354 go\r\n"); }
        else if (text.startsWith("QUIT")) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await createSmtpMailer({ url: `smtp://127.0.0.1:${port}`, from: "S <s@example.com>" }).send({ ...mail, html: "<p>Hi</p>" });
    server.close();
    const all = received.join("");
    expect(all).toContain("RCPT TO:<ann@example.com>");
    expect(all).toMatch(/token=(3D)?abc/);
    expect(all).toMatch(/multipart\/alternative[^]*text\/plain[^]*text\/html[^]*<p>Hi<\/p>/);
  });
});

describe("configuration", () => {
  const key = () => randomBytes(32).toString("base64");
  const env = { DATABASE_URL: "x", JWT_SECRET: key(), ANCHOR_SECRET: key(), APP_ORIGIN: "https://a.example" };
  const production = {
    ...env, NODE_ENV: "production", ANCHOR_STORE: "s3", ANCHOR_S3_BUCKET: "b", MAIL_TRANSPORT: "resend", MAIL_FROM: "s@a.example", RESEND_API_KEY: "k",
  };

  it("refuses weak or shared keys and plain http", () => {
    expect(loadConfig(env)).toMatchObject({ PORT: 3000, anchor: { ANCHOR_STORE: "file" }, mail: { MAIL_TRANSPORT: "console" } });
    expect(loadConfig({ ...env, APP_ORIGIN: "http://localhost:5173" }).APP_ORIGIN).toBe("http://localhost:5173");
    expect(() => loadConfig({ ...env, JWT_SECRET: "short" })).toThrow(/32 random bytes/);
    expect(() => loadConfig({ ...env, ANCHOR_SECRET: "" })).toThrow(/ANCHOR_SECRET/);
    expect(() => loadConfig({ ...env, ANCHOR_SECRET: env.JWT_SECRET })).toThrow(/differ from JWT_SECRET/);
    expect(() => loadConfig({ ...env, APP_ORIGIN: "http://a.example" })).toThrow(/https/);
    expect(() => loadConfig({ ...env, APP_ORIGIN: "https://a.example/app" })).toThrow(/origin/);
  });

  it("refuses development settings in production", () => {
    expect(loadConfig(production)).toMatchObject({ anchor: { ANCHOR_RETENTION_DAYS: 365 } });
    expect(() => loadConfig({ ...production, ANCHOR_STORE: "file" })).toThrow(/s3 or webhook/);
    expect(() => loadConfig({ ...production, MAIL_TRANSPORT: "console" })).toThrow(/smtp or resend/);
    expect(() => loadConfig({ ...production, APP_ORIGIN: "http://localhost:5173" })).toThrow(/https in production/);
    expect(() => loadConfig({ ...production, ANCHOR_STORE: "webhook", ANCHOR_WEBHOOK_URL: "http://a.example", ANCHOR_WEBHOOK_TOKEN: "x".repeat(16) })).toThrow(/https/);
    expect(() => loadConfig({ ...production, ANCHOR_S3_BUCKET: "" })).toThrow(/ANCHOR_S3_BUCKET/);
  });
});
