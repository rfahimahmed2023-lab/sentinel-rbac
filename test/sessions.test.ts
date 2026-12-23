import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hashToken, revokeAllSessions, rotateRefreshToken as rotateIn, startSession } from "../src/auth/sessions.js";
import { loginAttempts, refreshTokens, sessions, users } from "../src/db/schema/index.js";
import { CHECK, closeAll, createUser, db, errorCode, UNIQUE } from "./helpers.js";

const rotateRefreshToken = (token: string) => db.transaction((tx) => rotateIn(tx, token));
const device = { activeOrganizationId: null, ip: "203.0.113.7", userAgent: null };

let userId: string;
let sessionId: string;
let first: string;
beforeEach(async () => {
  userId = await createUser();
  ({ sessionId, refreshToken: first } = await db.transaction((tx) => startSession(tx, { userId, ...device })));
});
afterAll(closeAll);

const session = async () => (await db.select().from(sessions).where(eq(sessions.id, sessionId)))[0]!;
async function rotate(token: string) {
  const result = await rotateRefreshToken(token);
  if (result.status !== "rotated") throw new Error(`expected rotation, got ${result.status}`);
  return result.refreshToken;
}

describe("refresh tokens", () => {
  it("stores only the hash", async () => {
    const [row] = await db.select().from(refreshTokens).where(eq(refreshTokens.sessionId, sessionId));
    expect(row!.tokenHash).toEqual(hashToken(first));
    expect(JSON.stringify(row)).not.toContain(first);
  });

  it("rotates, and links each token to the one it replaced", async () => {
    const second = await rotate(first);
    await rotate(second);
    const rows = await db.select().from(refreshTokens).where(eq(refreshTokens.sessionId, sessionId)).orderBy(refreshTokens.id);
    expect(rows.map((r) => r.usedAt !== null)).toEqual([true, true, false]);
    expect(rows.map((r) => r.previousTokenId)).toEqual([null, rows[0]!.id, rows[1]!.id]);
  });

  it("revokes the whole session when a used token comes back", async () => {
    const second = await rotate(first);
    expect(await rotateRefreshToken(first)).toEqual({
      status: "reused", session: { id: sessionId, userId, activeOrganizationId: null },
    });
    expect(await session()).toMatchObject({ revokedReason: "refresh_token_reuse", revokedAt: expect.any(Date) });
    expect(await rotateRefreshToken(second)).toEqual({ status: "invalid" });
  });

  it("lets only one of several simultaneous uses win", async () => {
    // Open the pool's connections first, or the calls would run one after another.
    await Promise.all(Array.from({ length: 10 }, () => db.execute(sql`select pg_sleep(0.05)`)));
    for (let round = 0; round < 10; round++) {
      const { refreshToken } = await db.transaction((tx) => startSession(tx, { userId, ...device }));
      const results = await Promise.all(Array.from({ length: 10 }, () => rotateRefreshToken(refreshToken)));
      expect(results.filter((r) => r.status === "rotated")).toHaveLength(1);
      expect(results.filter((r) => r.status === "reused")).toHaveLength(1);
    }
  });

  it("rejects unknown, expired and disabled", async () => {
    expect(await rotateRefreshToken("nope")).toEqual({ status: "invalid" });
    await db.update(refreshTokens).set({ expiresAt: new Date(0) }).where(eq(refreshTokens.sessionId, sessionId));
    expect(await rotateRefreshToken(first)).toEqual({ status: "invalid" });

    const fresh = await db.transaction((tx) => startSession(tx, { userId, ...device }));
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, userId));
    expect(await rotateRefreshToken(fresh.refreshToken)).toEqual({ status: "invalid" });
  });

  it("never outlives the session's absolute limit", async () => {
    const limit = new Date(Date.now() + 60_000);
    await db.update(sessions).set({ expiresAt: limit }).where(eq(sessions.id, sessionId));
    await rotate(first);
    const [newest] = await db.select().from(refreshTokens)
      .where(sql`${refreshTokens.sessionId} = ${sessionId} and ${refreshTokens.usedAt} is null`);
    expect(newest!.expiresAt).toEqual(limit);
  });

  it("revokes every session of a user", async () => {
    await db.transaction((tx) => revokeAllSessions(tx, userId, "password_reset"));
    expect(await rotateRefreshToken(first)).toEqual({ status: "invalid" });
  });

  it("allows only one unused token per session in the database itself", async () => {
    expect(await errorCode(db.insert(refreshTokens)
      .values({ sessionId, tokenHash: hashToken("x"), expiresAt: new Date() }))).toBe(UNIQUE);
  });
});

describe("failed sign-ins", () => {
  it("records attempts for unknown emails and requires a reason", async () => {
    const attempt = { email: "ghost@example.com", ip: "203.0.113.9", succeeded: false };
    await db.insert(loginAttempts).values({ ...attempt, failureReason: "unknown_email" });
    expect(await errorCode(db.insert(loginAttempts).values(attempt))).toBe(CHECK);
    expect(await errorCode(db.insert(loginAttempts)
      .values({ ...attempt, email: "Ghost@Example.com", failureReason: "x" }))).toBe(CHECK);
  });
});
