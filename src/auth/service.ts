import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { type NewAuditEvent, recordAuditEvent } from "../db/audit.js";
import { type Database, setContext, type Transaction, withContext } from "../db/client.js";
import type { Permission } from "../db/permissions.js";
import {
  membershipRoles, memberships, organizations, rolePermissions, roles, sessions, users, userTokens, userTokenPurpose,
} from "../db/schema/index.js";
import type { Mail, Mailer } from "../mail.js";
import { ACCESS_TOKEN_LIFETIME_SECONDS, type AccessClaims, signAccessToken, verifyAccessToken } from "./access-token.js";
import { AppError, invalidCredentials, invalidLink, notFound, notSignedIn } from "./errors.js";
import { hashPassword, verifyPassword } from "./password.js";
import { findSession, hashToken, revokeAllSessions, revokeSession, rotateRefreshToken, startSession } from "./sessions.js";
import { beginAttempt, finishAttempt, limitRate, limitRateByIp } from "./throttle.js";

const HOUR = 60 * 60;
const RESET_LINK_SECONDS = HOUR / 2;
const VERIFY_LINK_SECONDS = 24 * HOUR;

export interface RequestInfo {
  ip: string;
  userAgent: string | null;
  requestId: string;
}

export interface SignedIn {
  accessToken: string;
  expiresIn: number;
  organizationId: string | null;
  /** For the HttpOnly cookie. Never put it in a response body. */
  refreshToken: string;
}

export interface AuthDependencies {
  db: Database;
  jwtKey: Uint8Array;
  mailer: Mailer;
  appOrigin: string;
  /**
   * Shortest time a public form takes to answer. It hides the few milliseconds of extra database
   * work done when an account exists. Keep it above the usual working time.
   */
  minimumResponseMs?: number;
}

type EventDetails = Pick<NewAuditEvent, "action" | "outcome"> &
  Partial<Pick<NewAuditEvent, "severity" | "targetType" | "targetId" | "changes" | "sessionId">>;

export type AuthService = ReturnType<typeof createAuthService>;

export function createAuthService({ db, jwtKey, mailer, appOrigin, minimumResponseMs = 400 }: AuthDependencies) {
  // ---------------------------------------------------------------- Audit

  /** Writes to one company's chain, or to the no-company chain. Changes the context, so call it last. */
  async function audit(
    tx: Transaction, info: RequestInfo, organizationId: string | null, userId: string | null, event: EventDetails,
  ) {
    await setContext(tx, { ...(organizationId && { organizationId }), ...(userId && { userId }) });
    await recordAuditEvent(tx, {
      ...event, ...info, organizationId, actorUserId: userId, actorType: userId ? "user" : "anonymous",
    });
  }

  /** The user's active companies, longest-standing first. */
  async function companiesOf(tx: Transaction, userId: string) {
    await setContext(tx, { userId });
    return tx
      .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(organizations.status, "active")))
      .orderBy(asc(memberships.createdAt), asc(memberships.id));
  }

  /**
   * Writes to every company the user belongs to, because a threat to the account threatens each of
   * them. Chains are locked in id order, so two of these cannot deadlock.
   */
  async function auditEverywhere(
    tx: Transaction, info: RequestInfo, userId: string, actorId: string | null, event: EventDetails,
  ) {
    const ids = (await companiesOf(tx, userId)).map((company) => company.id).sort();
    for (const id of ids.length ? ids : [null]) {
      await audit(tx, info, id, actorId, { targetType: "user", targetId: userId, ...event });
    }
  }

  // ---------------------------------------------------------------- Helpers

  /** Emails go out after the transaction, unawaited, so their speed reveals nothing. */
  function send(mail: Mail) {
    mailer.send(mail).catch((error) => console.error("Email could not be sent:", error));
  }

  /** The token sits after #, which browsers never send to servers, so it stays out of access logs. */
  const link = (page: string, token: string) => `${appOrigin}/${page}#token=${token}`;

  async function evenTiming<T>(work: () => Promise<T>): Promise<T> {
    const [result] = await Promise.allSettled([work(), sleep(minimumResponseMs)]);
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }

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
    return () => send({
      to: user.email,
      subject: "Confirm your email address",
      text: `Open this link and enter your password to finish signing up:\n${link("verify-email", token)}\n\nIt works for 24 hours. If you did not sign up, ignore this email.`,
    });
  }

  const newAccessToken = (claims: AccessClaims) => signAccessToken(jwtKey, claims);

  // ---------------------------------------------------------------- Sign-in

  /** Shared by plain sign-in and by the email confirmation link, so both get the same protection. */
  async function signIn(
    credentials: { email: string; password: string }, info: RequestInfo, verificationToken?: string,
  ): Promise<SignedIn> {
    const { email, password } = credentials;
    const attempt = await beginAttempt(db, { email, ip: info.ip, userAgent: info.userAgent });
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
        userId: user.id, activeOrganizationId: organizationId, ip: info.ip, userAgent: info.userAgent,
      });
      if (verificationToken) {
        await audit(tx, info, organizationId, user.id, { action: "auth.email_verified", outcome: "success", sessionId });
      }
      await audit(tx, info, organizationId, user.id, { action: "auth.login_succeeded", outcome: "success", sessionId });
      const accessToken = await newAccessToken({ userId: user.id, sessionId, organizationId });
      return { accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, refreshToken };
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
      const passwordHash = await hashPassword(input.password);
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

        const organizationId = randomUUID();
        await setContext(tx, { organizationId, userId: user.id });
        await tx.insert(organizations)
          .values({ id: organizationId, name: input.organizationName, slug: slugFor(input.organizationName) });
        const [membership] = await tx.insert(memberships).values({ organizationId, userId: user.id }).returning();
        const [owner] = await tx.select({ id: roles.id }).from(roles)
          .where(and(eq(roles.organizationId, organizationId), eq(roles.systemRole, "owner")));
        await tx.insert(membershipRoles)
          .values({ organizationId, membershipId: membership!.id, roleId: owner!.id, grantedBy: user.id });
        await audit(tx, info, organizationId, user.id, {
          action: "auth.registered", outcome: "success", targetType: "organization", targetId: organizationId,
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
    forgotPassword: (email: string, info: RequestInfo): Promise<void> => evenTiming(async () => {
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
      send({
        to: email,
        subject: "Reset your password",
        text: `Choose a new password here:\n${link("reset-password", token)}\n\nThe link works once, for 30 minutes. If you did not ask for it, ignore this email.`,
      });
    }),

    /** Also confirms the email address, ends every session and clears a lockout. */
    async resetPassword(input: { token: string; password: string }, info: RequestInfo): Promise<void> {
      await limitRateByIp(db, "reset", info.ip, 20, HOUR);
      const usable = usableLink(input.token, "password_reset");
      const [candidate] = await db.select({ id: userTokens.id }).from(userTokens).where(usable);
      if (!candidate) throw invalidLink();
      const passwordHash = await hashPassword(input.password);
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
        });
        return before!.email;
      });
      send({
        to: email,
        subject: "Your password was changed",
        text: `Your password was changed and every device was signed out. If this was not you, reset it now:\n${appOrigin}/forgot-password`,
      });
    },

    // -------------------------------------------------------------- Sessions

    async refresh(token: string, info: RequestInfo): Promise<SignedIn> {
      const signedIn = await db.transaction(async (tx) => {
        const result = await rotateRefreshToken(tx, token);
        if (result.status === "invalid") return undefined;
        const { id: sessionId, userId, activeOrganizationId } = result.session;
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
        await audit(tx, info, session.activeOrganizationId, session.userId, {
          action: "auth.logged_out", outcome: "success", sessionId: session.id,
        });
      });
    },

    /** Checks the token, then the session behind it, so revoking a session takes effect at once. */
    async authenticate(accessToken: string): Promise<AccessClaims> {
      const claims = await verifyAccessToken(jwtKey, accessToken);
      if (!claims) throw notSignedIn();
      const [live] = await db.select({ id: sessions.id }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(
          eq(sessions.id, claims.sessionId), eq(sessions.userId, claims.userId), isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()), eq(users.status, "active"),
        ));
      if (!live) throw notSignedIn();
      return claims;
    },

    /**
     * Lets a request act on a company only if its token was issued for that company and the user is
     * still an active member. Everything else looks like a company that does not exist.
     */
    async authorizeCompany(claims: AccessClaims, organizationId: string, info: RequestInfo): Promise<void> {
      if (claims.organizationId === organizationId) {
        const isMember = await db.transaction(async (tx) =>
          (await companiesOf(tx, claims.userId)).some((company) => company.id === organizationId));
        if (isMember) return;
      }
      await db.transaction((tx) => audit(tx, info, claims.organizationId, claims.userId, {
        action: "auth.company_access_denied", outcome: "denied", severity: "warning", sessionId: claims.sessionId,
        targetType: "organization", targetId: organizationId,
      }));
      throw notFound();
    },

    /**
     * Returns an access token for another of the user's companies. The refresh token stays the
     * same. Older access tokens still work, but only for the company they name.
     */
    async switchOrganization(claims: AccessClaims, organizationId: string, info: RequestInfo) {
      const allowed = await db.transaction(async (tx) => {
        const isMember = (await companiesOf(tx, claims.userId)).some((company) => company.id === organizationId);
        const event = { targetType: "organization", targetId: organizationId, sessionId: claims.sessionId } as const;
        if (isMember) {
          await tx.update(sessions).set({ activeOrganizationId: organizationId }).where(eq(sessions.id, claims.sessionId));
          await audit(tx, info, organizationId, claims.userId, {
            ...event, action: "auth.organization_switched", outcome: "success",
          });
        } else {
          await audit(tx, info, claims.organizationId, claims.userId, {
            ...event, action: "auth.organization_switch_denied", outcome: "denied", severity: "warning",
          });
        }
        return isMember;
      });
      if (!allowed) throw notFound();
      const accessToken = await newAccessToken({ ...claims, organizationId });
      return { accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId };
    },

    async me(claims: AccessClaims) {
      return withContext(db, { userId: claims.userId }, async (tx) => {
        const [user] = await tx.select({ id: users.id, email: users.email, name: users.name })
          .from(users).where(eq(users.id, claims.userId));
        return {
          user: user!, organizations: await companiesOf(tx, claims.userId), activeOrganizationId: claims.organizationId,
        };
      });
    },

    /** The combined permissions of the user's roles in the token's company. */
    async permissionsOf({ userId, organizationId }: AccessClaims): Promise<Permission[]> {
      if (!organizationId) return [];
      return withContext(db, { userId, organizationId }, async (tx) => {
        const rows = await tx.selectDistinct({ key: rolePermissions.permissionKey }).from(memberships)
          .innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id))
          .innerJoin(rolePermissions, eq(rolePermissions.roleId, membershipRoles.roleId))
          .where(and(eq(memberships.userId, userId), eq(memberships.status, "active")))
          .orderBy(rolePermissions.permissionKey);
        return rows.map((row) => row.key as Permission);
      });
    },

    async listSessions(claims: AccessClaims) {
      const rows = await db.select({
        id: sessions.id, ip: sessions.ip, userAgent: sessions.userAgent,
        createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt,
      }).from(sessions)
        .where(and(eq(sessions.userId, claims.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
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

function slugFor(name: string): string {
  const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${base.replace(/-+$/, "") || "company"}-${randomBytes(4).toString("hex")}`;
}
