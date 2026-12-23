import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.js";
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
  device: { userId: string; ip?: string; userAgent?: string },
): Promise<{ sessionId: string; refreshToken: string }> {
  const [session] = await tx
    .insert(sessions)
    .values({ ...device, expiresAt: new Date(Date.now() + SESSION_LIFETIME_MS) })
    .returning({ id: sessions.id, expiresAt: sessions.expiresAt });
  return { sessionId: session!.id, refreshToken: await issueToken(tx, session!, null) };
}

export type RotationResult =
  | { status: "rotated"; sessionId: string; userId: string; refreshToken: string }
  /** The token had already been used, so someone holds a copy. The session is now revoked. */
  | { status: "reused"; sessionId: string; userId: string }
  | { status: "invalid" };

/**
 * Swaps a refresh token for a new one. Opens its own transaction and never throws on reuse,
 * because an error thrown inside a caller's transaction would undo the revocation.
 */
export function rotateRefreshToken(db: Database, token: string): Promise<RotationResult> {
  return db.transaction(async (tx) => {
    // The row lock makes a second request with the same token wait, then see it as used.
    const [current] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, hashToken(token)))
      .for("update");
    if (!current) return { status: "invalid" };

    const [session] = await tx
      .select({
        id: sessions.id,
        userId: sessions.userId,
        expiresAt: sessions.expiresAt,
        revokedAt: sessions.revokedAt,
        userStatus: users.status,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, current.sessionId))
      .for("update", { of: sessions });

    const now = new Date();
    if (!session || session.revokedAt || session.expiresAt <= now || session.userStatus !== "active") {
      return { status: "invalid" };
    }
    const { id: sessionId, userId } = session;
    if (current.usedAt) {
      await revokeSession(tx, sessionId, "refresh_token_reuse");
      return { status: "reused", sessionId, userId };
    }
    if (current.expiresAt <= now) return { status: "invalid" };

    await tx.update(refreshTokens).set({ usedAt: now }).where(eq(refreshTokens.id, current.id));
    await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, sessionId));
    return { status: "rotated", sessionId, userId, refreshToken: await issueToken(tx, session, current.id) };
  });
}

export async function revokeSession(tx: Transaction, sessionId: string, reason: string): Promise<void> {
  await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/** Use after a password reset or when a user is disabled. */
export async function revokeAllSessions(tx: Transaction, userId: string, reason: string): Promise<void> {
  await tx
    .update(sessions)
    .set({ revokedAt: new Date(), revokedReason: reason })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}
