import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { Transaction } from "../db/client.js";
import { refreshTokens, sessions, users } from "../db/schema/index.js";

const HOUR = 60 * 60 * 1000;
export const SESSION_LIFETIME_MS = 24 * HOUR;
/** Also the idle limit: a device that does not refresh for this long is signed out. */
export const REFRESH_TOKEN_LIFETIME_MS = 1 * HOUR;

/** A fast hash is right here: unlike a password, a 256-bit random token cannot be guessed. */
export const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();

async function issueToken(
  tx: Transaction,
  session: { id: string; expiresAt: Date },
  previousTokenId: string | null,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await tx.insert(refreshTokens).values({
    sessionId: session.id,
    previousTokenId,
    tokenHash: hashToken(token),
    expiresAt: new Date(Math.min(Date.now() + REFRESH_TOKEN_LIFETIME_MS, session.expiresAt.getTime())),
  });
  return token;
}

/** Call only after the password check. The returned token is shown once and cannot be recovered. */
export async function startSession(
  tx: Transaction,
  device: { userId: string; activeOrganizationId: string | null; ip: string | null; userAgent: string | null },
): Promise<{ sessionId: string; refreshToken: string }> {
  const [session] = await tx
    .insert(sessions)
    .values({ ...device, expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS) })
    .returning({ id: sessions.id, expiresAt: sessions.expiresAt });
  return { sessionId: session!.id, refreshToken: await issueToken(tx, session!, null) };
}

export type RotationResult =
  | { status: "rotated"; session: SessionInfo; refreshToken: string }
  /** The token had already been used, so someone holds a copy. The session is now revoked. */
  | { status: "reused"; session: SessionInfo }
  | { status: "invalid" };

export interface SessionInfo {
  id: string;
  userId: string;
  activeOrganizationId: string | null;
}

/**
 * Swaps a refresh token for a new one. The caller must commit on "reused" as well: throwing
 * inside the transaction would undo the revocation.
 */
export async function rotateRefreshToken(tx: Transaction, token: string): Promise<RotationResult> {
  // The row lock makes a second request with the same token wait, then see it as used.
  const [current] = await tx
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, hashToken(token)))
    .for("update");
  if (!current) return { status: "invalid" };

  const [row] = await tx
    .select({ session: sessions, userStatus: users.status })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, current.sessionId))
    .for("update", { of: sessions });

  const now = new Date();
  if (!row || row.session.revokedAt || row.session.expiresAt <= now || row.userStatus !== "active") {
    return { status: "invalid" };
  }
  const { id, userId, activeOrganizationId } = row.session;
  const session = { id, userId, activeOrganizationId };
  if (current.usedAt) {
    await revokeSession(tx, id, "refresh_token_reuse");
    return { status: "reused", session };
  }
  if (current.expiresAt <= now) return { status: "invalid" };

  await tx.update(refreshTokens).set({ usedAt: now }).where(eq(refreshTokens.id, current.id));
  await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
  return { status: "rotated", session, refreshToken: await issueToken(tx, row.session, current.id) };
}

/** Finds the live session a refresh token belongs to, even if the token itself was already used. */
export async function findSession(tx: Transaction, token: string): Promise<SessionInfo | undefined> {
  const [row] = await tx
    .select({ id: sessions.id, userId: sessions.userId, activeOrganizationId: sessions.activeOrganizationId })
    .from(refreshTokens)
    .innerJoin(sessions, eq(sessions.id, refreshTokens.sessionId))
    .where(and(eq(refreshTokens.tokenHash, hashToken(token)), isNull(sessions.revokedAt)));
  return row;
}

/** Returns false if the session was already revoked. */
export async function revokeSession(tx: Transaction, sessionId: string, reason: string): Promise<boolean> {
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return revoked.length > 0;
}

/** Use after a password change or when a user is disabled. `except` keeps one session open. */
export async function revokeAllSessions(tx: Transaction, userId: string, reason: string, except?: string): Promise<void> {
  await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), except ? ne(sessions.id, except) : undefined));
}

/** The kill-switch: ends every session the user has open in one company, on every device. */
export async function revokeCompanySessions(
  tx: Transaction, userId: string, organizationId: string, reason: string,
): Promise<number> {
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(
      eq(sessions.userId, userId), eq(sessions.activeOrganizationId, organizationId), isNull(sessions.revokedAt),
    ))
    .returning({ id: sessions.id });
  return revoked.length;
}
