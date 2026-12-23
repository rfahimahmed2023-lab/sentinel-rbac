import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { type Database, setContext, type Transaction, withContext } from "../db/client.js";
import { sessions, users, userTokens, userTokenPurpose } from "../db/schema/index.js";
import { isDemoEmail, maskVisitor } from "../demo-access.js";
import { createOutbox, type Mailer } from "../mail.js";
import { confirmationEmail, passwordResetEmail } from "../mail/template.js";
import { findMember, type Member } from "../orgs/access.js";
import { createCompany } from "../orgs/create-company.js";
import {
  ACCESS_TOKEN_LIFETIME_SECONDS, type AccessClaims, signAccessToken, signStepUpToken, STEP_UP_LIFETIME_SECONDS,
  verifyAccessToken, verifyStepUpToken,
} from "./access-token.js";
import { type AccessDenied, AppError, hidden, invalidCredentials, invalidLink, notFound, notSignedIn } from "./errors.js";
import type { LeakCheck } from "./leaked-passwords.js";
import { hashNewPassword, verifyPassword } from "./password.js";
import { findSession, hashToken, revokeAllSessions, revokeSession, rotateRefreshToken, startSession } from "./sessions.js";
import { beginAttempt, finishAttempt, limitRate, limitRateByIp } from "./throttle.js";
import { audit, auditedTransaction, auditEverywhere, companiesOf, recordDenial, type RequestInfo } from "./trail.js";

const HOUR = 60 * 60;
const RESET_LINK_SECONDS = HOUR / 2;
const VERIFY_LINK_SECONDS = 24 * HOUR;

export interface SignedIn {
  accessToken: string;
  expiresIn: number;
  organizationId: string | null;
  /** Only for a shared demo account, so that the dashboard can explain what is switched off. */
  demo?: true;
  /** For the HttpOnly cookie. Never put it in a response body. */
  refreshToken: string;
}

export interface AuthDependencies {
  db: Database;
  jwtKey: Uint8Array;
  mailer: Mailer;
  appOrigin: string;
  isLeaked: LeakCheck;
  /**
   * Shortest time a public form takes to answer. It hides the few milliseconds of extra database
   * work done when an account exists. Keep it above the usual working time.
   */
  minimumResponseMs?: number;
  /**
   * On a public server the demo accounts can look but not change anything, and their visitors' addresses are masked.
   * Off on a developer's machine, where the demo company is a place to try things.
   */
  guardDemo?: boolean;
}

export type AuthService = ReturnType<typeof createAuthService>;

export function createAuthService({ db, jwtKey, mailer, appOrigin, isLeaked, minimumResponseMs = 400, guardDemo = false }: AuthDependencies) {
  const { send, link } = createOutbox(mailer, appOrigin);

  // ---------------------------------------------------------------- Helpers

  async function evenTiming<T>(work: () => Promise<T>): Promise<T> {
    const [result] = await Promise.allSettled([work(), sleep(minimumResponseMs)]);
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }

  const isDemo = (email: string) => guardDemo && isDemoEmail(email);
  const seenAs = (email: string, info: RequestInfo) => (isDemo(email) ? maskVisitor(info) : info);
  const emailOf = async (tx: Transaction, userId: string) =>
    (await tx.select({ email: users.email }).from(users).where(eq(users.id, userId)))[0]!.email;

  type Purpose = (typeof userTokenPurpose.enumValues)[number];

  /** Replaces any earlier unused link of the same kind. */
  async function issueLinkToken(tx: Transaction, userId: string, purpose: Purpose, seconds: number) {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await cancelLinks(tx, userId, purpose);
    const token = randomBytes(32).toString("base64url");
    await tx.insert(userTokens)
      .values({ userId, purpose, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + seconds * 1000) });
    return token;
  }

  const cancelLinks = (tx: Transaction, userId: string, purpose: Purpose) =>
    tx.update(userTokens).set({ usedAt: new Date() })
      .where(and(eq(userTokens.userId, userId), eq(userTokens.purpose, purpose), isNull(userTokens.usedAt)));

  const usableLink = (token: string, purpose: Purpose) =>
    and(eq(userTokens.tokenHash, hashToken(token)), eq(userTokens.purpose, purpose),
      isNull(userTokens.usedAt), gt(userTokens.expiresAt, new Date()));

  async function sendVerification(tx: Transaction, user: { id: string; email: string }) {
    const token = await issueLinkToken(tx, user.id, "email_verification", VERIFY_LINK_SECONDS);
    return () => send({ to: user.email, ...confirmationEmail(link("verify-email", token)) });
  }

  const sendPasswordChanged = (to: string) => send({
    to,
    subject: "Your password was changed",
    text: `Your password was changed and your other devices were signed out. If this was not you, reset it now:\n${appOrigin}/forgot-password`,
  });

  /** Checks the password of someone already signed in, with the same limits as signing in. */
  async function confirmPassword(
    claims: AccessClaims, password: string, info: RequestInfo, failedAction: string, succeededAction?: string,
  ) {
    const [user] = await db.select().from(users).where(eq(users.id, claims.userId));
    const attempt = await beginAttempt(
      db, { email: user!.email, ip: info.ip, userAgent: info.userAgent }, { neverLock: isDemo(user!.email) });
    const matches = await verifyPassword(user!.passwordHash, password);
    await db.transaction(async (tx) => {
      await finishAttempt(tx, attempt.attemptId, matches ? null : "wrong_password");
      const action = matches ? succeededAction : failedAction;
      if (!action) return;
      await audit(tx, info, claims.organizationId, claims.userId, {
        action, sessionId: claims.sessionId,
        outcome: matches ? "success" : "failure", severity: matches ? "info" : "warning",
        changes: matches ? {} : { locked_for_seconds: attempt.locksFor },
      });
    });
    if (!matches) throw new AppError(403, "wrong_password", "The password is incorrect.");
    return user!;
  }

  const newAccessToken = (claims: AccessClaims) => signAccessToken(jwtKey, claims);

  // ---------------------------------------------------------------- Sign-in

  /** Shared by plain sign-in and by the email confirmation link, so both get the same protection. */
  async function signIn(
    credentials: { email: string; password: string }, request: RequestInfo, verificationToken?: string,
  ): Promise<SignedIn> {
    const { email, password } = credentials;
    const info = seenAs(email, request);
    const attempt = await beginAttempt(db, { email, ip: info.ip, userAgent: info.userAgent }, { neverLock: isDemo(email) });
    const [user] = await db.select().from(users).where(eq(users.email, email));
    const matches = await verifyPassword(user?.passwordHash, password);

    const problem =
      !user ? "unknown_email"
      : !matches ? "wrong_password"
      : user.status !== "active" ? "user_disabled"
      : !user.emailVerifiedAt && !verificationToken ? "email_not_verified"
      : null;

    if (!user || problem) {
      const sendMail = await db.transaction(async (tx) => {
        await finishAttempt(tx, attempt.attemptId, problem);
        const mail = user && problem === "email_not_verified" ? await sendVerification(tx, user) : undefined;
        const failed = { action: "auth.login_failed", outcome: "failure", changes: { reason: problem } } as const;
        const locked = {
          action: "auth.login_locked", outcome: "denied", severity: "warning", changes: { seconds: attempt.locksFor },
        } as const;
        for (const event of attempt.locksFor > 0 ? [failed, locked] : [failed]) {
          if (user) await auditEverywhere(tx, info, user.id, null, event);
          else await audit(tx, info, null, null, { ...event, targetType: "login_attempt", targetId: attempt.attemptId });
        }
        return mail;
      });
      sendMail?.();
      // Safe to say: only someone with the right password gets here.
      if (problem === "email_not_verified") {
        throw new AppError(403, "email_not_verified", "Confirm your email address first. We have sent you a new link.");
      }
      throw invalidCredentials();
    }

    return db.transaction(async (tx) => {
      if (verificationToken) {
        const [used] = await tx.update(userTokens).set({ usedAt: new Date() })
          .where(and(usableLink(verificationToken, "email_verification"), eq(userTokens.userId, user.id))).returning();
        if (!used) throw invalidLink();
        await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
      }
      await finishAttempt(tx, attempt.attemptId, null);

      const [previous] = await tx.select({ organizationId: sessions.activeOrganizationId }).from(sessions)
        .where(eq(sessions.userId, user.id)).orderBy(desc(sessions.createdAt)).limit(1);
      const companies = await companiesOf(tx, user.id);
      const company = companies.find((c) => c.id === previous?.organizationId) ?? companies[0];
      const organizationId = company?.id ?? null;

      const { sessionId, refreshToken } = await startSession(tx, {
        userId: user.id, activeOrganizationId: organizationId, ip: info.masked ? null : info.ip, userAgent: info.userAgent,
      });
      if (verificationToken) {
        await audit(tx, info, organizationId, user.id, { action: "auth.email_verified", outcome: "success", sessionId });
      }
      await audit(tx, info, organizationId, user.id, { action: "auth.login_succeeded", outcome: "success", sessionId });
      const accessToken = await newAccessToken({ userId: user.id, sessionId, organizationId });
      return {
        accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, refreshToken, ...(info.masked && { demo: true }),
      };
    });
  }

  return {
    // -------------------------------------------------------------- Registration

    /** Answers the same whether or not the email is taken. Only the mailbox owner finds out. */
    register: (
      input: { email: string; name: string; password: string; organizationName: string }, info: RequestInfo,
    ): Promise<void> => evenTiming(async () => {
      await limitRateByIp(db, "register", info.ip, 10, HOUR);
      await limitRate(db, `register:${input.email}`, 5, HOUR);
      // Before looking up the email, so the answer says nothing about it.
      const { passwordHash, leakCheck } = await hashNewPassword(input.password, isLeaked);
      const sendMail = await db.transaction(async (tx) => {
        const [user] = await tx.insert(users)
          .values({ email: input.email, name: input.name, passwordHash })
          .onConflictDoNothing({ target: users.email })
          .returning();
        if (!user) {
          await audit(tx, info, null, null, { action: "auth.register_failed", outcome: "failure", changes: { reason: "email_taken" } });
          return () => send({
            to: input.email,
            subject: "You already have an account",
            text: `Someone tried to sign up with this address, but it already has an account. Sign in or reset your password:\n${appOrigin}/forgot-password\n\nIf this was not you, ignore this email.`,
          });
        }
        const mail = await sendVerification(tx, user);

        const { id: organizationId } = await createCompany(tx, user.id, input.organizationName);
        await audit(tx, info, organizationId, user.id, {
          action: "auth.registered", outcome: "success", targetType: "organization", targetId: organizationId,
          changes: { leak_check: leakCheck },
        });
        return mail;
      });
      sendMail();
    }),

    /**
     * Asks for the password as well as the link. Otherwise someone could sign up with your address
     * and a password they know, and wait for you to click "confirm".
     */
    verifyEmail: (input: { token: string; password: string }, info: RequestInfo): Promise<SignedIn> =>
      evenTiming(async () => {
        const [found] = await db.select({ email: users.email }).from(userTokens)
          .innerJoin(users, eq(users.id, userTokens.userId))
          .where(usableLink(input.token, "email_verification"));
        if (!found) throw invalidLink();
        return signIn({ email: found.email, password: input.password }, info, input.token);
      }),

    login: (input: { email: string; password: string }, info: RequestInfo): Promise<SignedIn> =>
      evenTiming(() => signIn(input, info)),

    // -------------------------------------------------------------- Password reset

    /** Works during a lockout, so nobody can keep a user out by failing on purpose. */
    forgotPassword: (email: string, request: RequestInfo): Promise<void> => evenTiming(async () => {
      const info = seenAs(email, request);
      await limitRateByIp(db, "forgot", info.ip, 20, HOUR);
      await limitRate(db, `forgot:${email}`, 5, HOUR);
      const [user] = await db.select().from(users).where(and(eq(users.email, email), eq(users.status, "active")));
      const token = await db.transaction(async (tx) => {
        const event = { action: "auth.password_reset_requested", outcome: user ? "success" : "failure" } as const;
        if (!user) return void (await audit(tx, info, null, null, event));
        const issued = await issueLinkToken(tx, user.id, "password_reset", RESET_LINK_SECONDS);
        await auditEverywhere(tx, info, user.id, null, event);
        return issued;
      });
      if (!token) return;
      send({ to: email, ...passwordResetEmail(link("reset-password", token)) });
    }),

    /** Also confirms the email address, ends every session and clears a lockout. */
    async resetPassword(input: { token: string; password: string }, info: RequestInfo): Promise<void> {
      await limitRateByIp(db, "reset", info.ip, 20, HOUR);
      const usable = usableLink(input.token, "password_reset");
      const [candidate] = await db.select({ id: userTokens.id }).from(userTokens).where(usable);
      if (!candidate) throw invalidLink();
      // A leaked password does not use up the link.
      const { passwordHash, leakCheck } = await hashNewPassword(input.password, isLeaked);
      const email = await db.transaction(async (tx) => {
        const [used] = await tx.update(userTokens).set({ usedAt: new Date() }).where(usable).returning();
        if (!used) throw invalidLink();
        const [before] = await tx.select().from(users).where(eq(users.id, used.userId));
        const now = new Date();
        await tx.update(users)
          .set({ passwordHash, passwordChangedAt: now, emailVerifiedAt: before!.emailVerifiedAt ?? now })
          .where(eq(users.id, used.userId));
        await cancelLinks(tx, used.userId, "email_verification");
        await revokeAllSessions(tx, used.userId, "password_reset");
        await auditEverywhere(tx, info, used.userId, used.userId, {
          action: "auth.password_reset", outcome: "success", severity: "warning",
          changes: { leak_check: leakCheck },
        });
        return before!.email;
      });
      sendPasswordChanged(email);
    },

    /** For someone signed in. Signs out every other device. Shares the sign-in lockout. */
    async changePassword(claims: AccessClaims, input: { currentPassword: string; newPassword: string }, info: RequestInfo) {
      const user = await confirmPassword(claims, input.currentPassword, info, "auth.password_change_failed");
      const { passwordHash, leakCheck } = await hashNewPassword(input.newPassword, isLeaked);
      await db.transaction(async (tx) => {
        await tx.update(users).set({ passwordHash, passwordChangedAt: new Date() }).where(eq(users.id, user.id));
        await cancelLinks(tx, user.id, "password_reset");
        await revokeAllSessions(tx, user.id, "password_changed", claims.sessionId);
        await auditEverywhere(tx, info, user.id, user.id, {
          action: "auth.password_changed", outcome: "success", severity: "warning", sessionId: claims.sessionId,
          changes: { leak_check: leakCheck },
        });
      });
      sendPasswordChanged(user.email);
    },

    // -------------------------------------------------------------- Sessions

    async refresh(token: string, request: RequestInfo): Promise<SignedIn> {
      const signedIn = await db.transaction(async (tx) => {
        const result = await rotateRefreshToken(tx, token);
        if (result.status === "invalid") return undefined;
        const { id: sessionId, userId, activeOrganizationId } = result.session;
        const info = seenAs(await emailOf(tx, userId), request);
        if (result.status === "reused") {
          await auditEverywhere(tx, info, userId, null, {
            action: "auth.refresh_token_reused", outcome: "denied", severity: "critical", sessionId,
            changes: { session_revoked: true },
          });
          return undefined; // Returned, not thrown: a throw here would undo the revocation.
        }
        const companies = await companiesOf(tx, userId);
        const organizationId = companies.find((c) => c.id === activeOrganizationId)?.id ?? null;
        if (organizationId !== activeOrganizationId) {
          await tx.update(sessions).set({ activeOrganizationId: organizationId }).where(eq(sessions.id, sessionId));
        }
        await audit(tx, info, organizationId, userId, { action: "auth.token_refreshed", outcome: "success", sessionId });
        const accessToken = await newAccessToken({ userId, sessionId, organizationId });
        return {
          accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, refreshToken: result.refreshToken,
          ...(info.masked && { demo: true as const }),
        };
      });
      if (!signedIn) throw notSignedIn();
      return signedIn;
    },

    /** Takes the refresh token, so signing out works after the access token has expired. */
    async logout(token: string, info: RequestInfo): Promise<void> {
      await db.transaction(async (tx) => {
        const session = await findSession(tx, token);
        if (!session || !(await revokeSession(tx, session.id, "logout"))) return;
        await audit(tx, seenAs(await emailOf(tx, session.userId), info), session.activeOrganizationId, session.userId, {
          action: "auth.logged_out", outcome: "success", sessionId: session.id,
        });
      });
    },

    /** Checks the token, then the session behind it, so revoking a session takes effect at once. */
    async authenticate(accessToken: string, ip: string): Promise<AccessClaims> {
      const claims = await verifyAccessToken(jwtKey, accessToken);
      if (!claims) throw notSignedIn();
      const [live] = await db.select({ email: users.email }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(
          eq(sessions.id, claims.sessionId), eq(sessions.userId, claims.userId), isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()), eq(users.status, "active"),
        ));
      if (!live) throw notSignedIn();
      return isDemo(live.email) ? { ...claims, visitorIp: ip } : claims;
    },

    /**
     * Lets a request act on a company only if its token was issued for that company and the user is
     * still an active member. Everything else looks like a company that does not exist.
     */
    async authorizeCompany(claims: AccessClaims, organizationId: string, info: RequestInfo): Promise<Member> {
      return auditedTransaction(db, claims, info, async (tx) => {
        if (claims.organizationId === organizationId) {
          await setContext(tx, { organizationId, userId: claims.userId });
          const member = await findMember(tx, { userId: claims.userId });
          if (member?.active) return member;
        }
        throw hidden({ reason: "wrong_company", targetType: "organization", targetId: organizationId });
      });
    },

    /** Logs a refusal decided outside a transaction, then throws it. */
    async deny(claims: AccessClaims, info: RequestInfo, refusal: AccessDenied): Promise<never> {
      await recordDenial(db, claims, info, refusal.details);
      throw refusal;
    },

    /**
     * Returns an access token for another of the user's companies. The refresh token stays the
     * same. Older access tokens still work, but only for the company they name.
     */
    async switchOrganization(claims: AccessClaims, organizationId: string, info: RequestInfo) {
      await auditedTransaction(db, claims, info, async (tx) => {
        const target = { targetType: "organization", targetId: organizationId };
        if (!(await companiesOf(tx, claims.userId)).some((company) => company.id === organizationId)) {
          throw hidden({ reason: "switch_refused", ...target });
        }
        await tx.update(sessions).set({ activeOrganizationId: organizationId }).where(eq(sessions.id, claims.sessionId));
        await audit(tx, info, organizationId, claims.userId, {
          ...target, sessionId: claims.sessionId, action: "auth.organization_switched", outcome: "success",
        });
      });
      const accessToken = await newAccessToken({ ...claims, organizationId });
      return {
        accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, ...(claims.visitorIp && { demo: true as const }),
      };
    },

    async me(claims: AccessClaims) {
      return withContext(db, { userId: claims.userId }, async (tx) => {
        const [user] = await tx.select({ id: users.id, email: users.email, name: users.name, avatarUrl: users.avatarUrl })
          .from(users).where(eq(users.id, claims.userId));
        return {
          user: user!, organizations: await companiesOf(tx, claims.userId), activeOrganizationId: claims.organizationId,
        };
      });
    },

    /** Sets or removes the person's own picture. The log gets its type and size, not the picture. */
    async setAvatar(claims: AccessClaims, avatarUrl: string | null, info: RequestInfo): Promise<void> {
      await limitRate(db, `avatar:${claims.userId}`, 20, 60 * 60);
      await db.transaction(async (tx) => {
        const changed = await tx.update(users).set({ avatarUrl })
          .where(and(eq(users.id, claims.userId), sql`${users.avatarUrl} is distinct from ${avatarUrl}`))
          .returning({ id: users.id });
        if (!changed.length) return;
        const [type, data] = avatarUrl?.slice("data:".length).split(";base64,") ?? [];
        await auditEverywhere(tx, info, claims.userId, claims.userId, {
          action: avatarUrl ? "auth.avatar_updated" : "auth.avatar_removed", outcome: "success", sessionId: claims.sessionId,
          ...(data && { changes: { type, bytes: Buffer.byteLength(data, "base64") } }),
        });
      });
    },

    // -------------------------------------------------------------- Step-up

    /**
     * Checks the password again before a dangerous action. The result is a separate token, so
     * someone who steals only the access token cannot use it. Shares the sign-in lockout.
     */
    async stepUp(claims: AccessClaims, password: string, info: RequestInfo) {
      await confirmPassword(claims, password, info, "auth.step_up_failed", "auth.step_up_succeeded");
      return { stepUpToken: await signStepUpToken(jwtKey, claims), expiresIn: STEP_UP_LIFETIME_SECONDS };
    },

    /** Good only for the same user, session and company as the access token it is sent with. */
    async hasSteppedUp(claims: AccessClaims, stepUpToken: string): Promise<boolean> {
      const proof = await verifyStepUpToken(jwtKey, stepUpToken);
      return proof?.userId === claims.userId && proof.sessionId === claims.sessionId
        && proof.organizationId === claims.organizationId;
    },

    /** A visitor of the demo sees only their own device. The others belong to strangers. */
    async listSessions(claims: AccessClaims) {
      const rows = await db.select({
        id: sessions.id, ip: sessions.ip, userAgent: sessions.userAgent,
        createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt,
      }).from(sessions)
        .where(and(
          eq(sessions.userId, claims.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()),
          claims.visitorIp ? eq(sessions.id, claims.sessionId) : undefined,
        ))
        .orderBy(desc(sessions.lastSeenAt));
      return rows.map((row) => ({ ...row, current: row.id === claims.sessionId }));
    },

    async endSession(claims: AccessClaims, sessionId: string, info: RequestInfo): Promise<void> {
      await db.transaction(async (tx) => {
        const [own] = await tx.select({ id: sessions.id }).from(sessions)
          .where(and(eq(sessions.id, sessionId), eq(sessions.userId, claims.userId)));
        if (!own || !(await revokeSession(tx, sessionId, "ended_by_user"))) throw notFound();
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.session_ended", outcome: "success", sessionId: claims.sessionId,
          targetType: "session", targetId: sessionId,
        });
      });
    },
  };
}
