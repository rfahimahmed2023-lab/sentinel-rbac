import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { type Database, setContext, type Transaction, withContext } from "../db/client.js";
import { biometricChallenges, memberships, sessions, userBiometrics, userRecoveryCodes, users, userTokens, userTokenPurpose } from "../db/schema/index.js";
import type { LiveMembership } from "../control-plane/pdp.js";
import { isDemoEmail, maskVisitor } from "../demo-access.js";
import { createOutbox, type Mailer } from "../mail.js";
import { confirmationEmail, passwordResetEmail } from "../mail/template.js";
import { findMember, type Member } from "../orgs/access.js";
import { createCompany } from "../orgs/create-company.js";
import {
  ACCESS_TOKEN_LIFETIME_SECONDS, type AccessClaims, BIOMETRIC_LIFETIME_SECONDS, signAccessToken,
  signBiometricToken, signMfaPendingToken, signStepUpToken, STEP_UP_LIFETIME_SECONDS,
  verifyAccessToken, verifyBiometricToken, verifyMfaPendingToken, verifyStepUpToken,
} from "./access-token.js";
import { type AccessDenied, AppError, hidden, invalidCredentials, invalidLink, notFound, notSignedIn } from "./errors.js";
import type { LeakCheck } from "./leaked-passwords.js";
import { hashNewPassword, hashPassword, verifyPassword } from "./password.js";
import { findSession, hashToken, revokeAllSessions, revokeSession, rotateRefreshToken, startSession } from "./sessions.js";
import { beginAttempt, cancelAttempt, finishAttempt, limitRate, limitRateByIp } from "./throttle.js";
import { audit, auditedTransaction, auditEverywhere, companiesOf, recordDenial, type RequestInfo } from "./trail.js";
import { generateRecoveryCodes, normalizeRecoveryCode, verifyWebAuthnAssertion, verifyWebAuthnEnrollment } from "./webauthn.js";

/** True when PostgreSQL reports 42P01 (undefined_table), e.g. before a new migration has run. */
function isMissingRelationError(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

const HOUR = 60 * 60;
const RESET_LINK_SECONDS = 5 * 60;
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

export interface LoginChallenge {
  mfaRequired: true;
  mfaToken: string;
  challengeId: string;
  challenge: string;
  rpId: string;
  rpName: string;
  user: { id: string; name: string; displayName: string };
  allowCredentials: string[];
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

/** What the database says right now about the person and session behind a genuine access token. */
export interface Inspection {
  claims: AccessClaims & { tokenVersion: number };
  sessionLive: boolean;
  /** In the token's company. Null if the token names none or the person is not in it. */
  membership: LiveMembership | null;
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
  const versionOf = (company?: { tokenVersion: number }) => company && { tokenVersion: company.tokenVersion };

  /**
   * Reads the session and the membership in one statement, so a kill-switch is seen either whole or not at all.
   * Undefined for a token this server did not issue, or that has expired.
   */
  async function inspect(accessToken: string, ip: string): Promise<Inspection | undefined> {
    const claims = await verifyAccessToken(jwtKey, accessToken);
    if (!claims) return undefined;
    // With a user and no company selected, row security shows people exactly their own memberships.
    const [found] = await withContext(db, { userId: claims.userId }, (tx) => tx.select({
      email: users.email, userStatus: users.status, revokedAt: sessions.revokedAt, expiresAt: sessions.expiresAt,
      membership: {
        id: memberships.id, status: memberships.status, offboardedAt: memberships.offboardedAt,
        tokenVersion: memberships.tokenVersion, department: memberships.department, workspaceTier: memberships.workspaceTier,
      },
    }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .leftJoin(memberships, and(eq(memberships.userId, users.id), sql`${memberships.organizationId} = ${claims.organizationId}`))
      .where(and(eq(sessions.id, claims.sessionId), eq(sessions.userId, claims.userId))));
    if (!found) return undefined;
    return {
      claims: { ...claims, tokenVersion: claims.tokenVersion!, ...(isDemo(found.email) && { visitorIp: ip }) },
      sessionLive: !found.revokedAt && found.expiresAt > new Date() && found.userStatus === "active",
      membership: found.membership,
    };
  }

  // ---------------------------------------------------------------- Sign-in

  /** Shared by plain sign-in and by the email confirmation link, so both get the same protection. */
  async function issueUserSession(
    tx: Transaction, userId: string, info: RequestInfo, verificationToken?: string,
  ): Promise<SignedIn> {
    const [previous] = await tx.select({ organizationId: sessions.activeOrganizationId }).from(sessions)
      .where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt)).limit(1);
    const companies = await companiesOf(tx, userId);
    const company = companies.find((c) => c.id === previous?.organizationId) ?? companies[0];
    const organizationId = company?.id ?? null;

    const { sessionId, refreshToken } = await startSession(tx, {
      userId, activeOrganizationId: organizationId, ip: info.masked ? null : info.ip, userAgent: info.userAgent,
    });
    if (verificationToken) {
      await audit(tx, info, organizationId, userId, { action: "auth.email_verified", outcome: "success", sessionId });
    }
    await audit(tx, info, organizationId, userId, { action: "auth.login_succeeded", outcome: "success", sessionId });
    const accessToken = await newAccessToken({ userId, sessionId, organizationId, ...versionOf(company) });
    return {
      accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, refreshToken, ...(info.masked && { demo: true }),
    };
  }

  async function enrolledCredentialIds(userId: string): Promise<string[]> {
    try {
      const rows = await db.select({ credentialId: userBiometrics.credentialId })
        .from(userBiometrics)
        .where(eq(userBiometrics.userId, userId));
      return rows.map((row) => row.credentialId);
    } catch (err) {
      if (isMissingRelationError(err)) return [];
      throw err;
    }
  }

  async function signIn(
    credentials: { email: string; password: string }, request: RequestInfo, verificationToken?: string,
  ): Promise<SignedIn | LoginChallenge> {
    const { email, password } = credentials;
    const info = seenAs(email, request);
    const attempt = await beginAttempt(db, { email, ip: info.ip, userAgent: info.userAgent }, { neverLock: isDemo(email) });
    try {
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

      // Checked outside the transaction so an unapplied biometric migration degrades gracefully
      // instead of aborting the transaction and returning HTTP 500.
      const enrolled = !verificationToken && !isDemo(email) ? await enrolledCredentialIds(user.id) : [];

      return await db.transaction(async (tx) => {
        if (verificationToken) {
          const [used] = await tx.update(userTokens).set({ usedAt: new Date() })
            .where(and(usableLink(verificationToken, "email_verification"), eq(userTokens.userId, user.id))).returning();
          if (!used) throw invalidLink();
          await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
        }
        await finishAttempt(tx, attempt.attemptId, null);

        // If this user has enrolled biometrics (and is not a shared demo account), require hardware
        // biometric assertion (or single-use recovery code) BEFORE issuing any session or tokens.
        if (enrolled.length > 0) {
          const rpId = new URL(appOrigin).hostname;
          const challenge = randomBytes(32).toString("base64url");
          const [created] = await tx.insert(biometricChallenges)
            .values({
              userId: user.id,
              sessionId: null,
              organizationId: null,
              purpose: "login",
              challenge,
              rpId,
              expiresAt: new Date(Date.now() + 2 * 60 * 1000),
            })
            .returning({ id: biometricChallenges.id });
          const mfaToken = await signMfaPendingToken(jwtKey, user.id);
          return {
            mfaRequired: true as const,
            mfaToken,
            challengeId: created!.id,
            challenge,
            rpId,
            rpName: "Heimdall",
            user: { id: user.id, name: user.email, displayName: user.name },
            allowCredentials: enrolled,
          };
        }

        return issueUserSession(tx, user.id, info, verificationToken);
      });
    } catch (err) {
      if (!(err instanceof AppError)) {
        await cancelAttempt(db, attempt.attemptId).catch(() => {});
      }
      throw err;
    }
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
        return signIn({ email: found.email, password: input.password }, info, input.token) as Promise<SignedIn>;
      }),

    login: (input: { email: string; password: string }, info: RequestInfo): Promise<SignedIn | LoginChallenge> =>
      evenTiming(() => signIn(input, info)),

    /** Completes sign-in with a cryptographic WebAuthn assertion after password passed. */
    async completeBiometricLogin(
      input: {
        mfaToken: string;
        challengeId: string;
        credentialId: string;
        clientDataJSON: string;
        authenticatorData: string;
        signature: string;
      },
      info: RequestInfo,
    ): Promise<SignedIn> {
      const userId = await verifyMfaPendingToken(jwtKey, input.mfaToken);
      if (!userId) throw new AppError(403, "biometric_failed", "Sign-in verification expired. Sign in again.");
      const [user] = await db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, userId));
      if (!user || user.status !== "active") throw invalidCredentials();

      const [consumed] = await db.update(biometricChallenges)
        .set({ usedAt: new Date() })
        .where(and(
          eq(biometricChallenges.id, input.challengeId),
          eq(biometricChallenges.userId, userId),
          eq(biometricChallenges.purpose, "login"),
          isNull(biometricChallenges.usedAt),
          gt(biometricChallenges.expiresAt, new Date()),
        ))
        .returning();
      if (!consumed) {
        throw new AppError(403, "biometric_failed", "Biometric sign-in challenge expired or already used. Sign in again.");
      }

      const [stored] = await db.select()
        .from(userBiometrics)
        .where(and(eq(userBiometrics.userId, userId), eq(userBiometrics.credentialId, input.credentialId)));
      if (!stored) {
        throw new AppError(403, "biometric_failed", "This biometric device is not registered to your account.");
      }

      let newSignCount: number;
      try {
        ({ newSignCount } = verifyWebAuthnAssertion({
          clientDataJSON: input.clientDataJSON,
          authenticatorData: input.authenticatorData,
          signature: input.signature,
          publicKey: stored.publicKey,
          previousSignCount: stored.signCount,
          expectedChallenge: consumed.challenge,
          expectedOrigin: appOrigin,
          expectedRpId: consumed.rpId,
        }));
      } catch (err) {
        if (err instanceof AppError && err.code === "biometric_clone_suspected") {
          await db.transaction((tx) => auditEverywhere(tx, info, userId, stored.id, {
            action: "auth.biometric_clone_suspected",
            outcome: "denied",
            severity: "critical",
            changes: { device: stored.deviceName, previous_sign_count: stored.signCount },
          }));
        }
        throw err;
      }

      return db.transaction(async (tx) => {
        await tx.update(userBiometrics)
          .set({ signCount: newSignCount, lastUsedAt: new Date() })
          .where(eq(userBiometrics.id, stored.id));
        const signedIn = await issueUserSession(tx, userId, info);
        await audit(tx, info, signedIn.organizationId, userId, {
          action: "auth.biometric_verified",
          outcome: "success",
          changes: { device: stored.deviceName, ceremony: "login" },
        });
        return signedIn;
      });
    },

    /** Completes sign-in with a single-use Argon2id recovery code when biometrics fail (cut finger / dark room). */
    async completeRecoveryLogin(input: { mfaToken: string; code: string }, info: RequestInfo): Promise<SignedIn> {
      const userId = await verifyMfaPendingToken(jwtKey, input.mfaToken);
      if (!userId) throw new AppError(403, "invalid_recovery_code", "Sign-in verification expired. Sign in again.");
      await limitRate(db, `recovery:${userId}`, 5, HOUR);
      const [user] = await db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, userId));
      if (!user || user.status !== "active") throw invalidCredentials();

      const normalized = normalizeRecoveryCode(input.code);
      if (normalized.length < 8) {
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      const unused = await db.select({ id: userRecoveryCodes.id, codeHash: userRecoveryCodes.codeHash })
        .from(userRecoveryCodes)
        .where(and(eq(userRecoveryCodes.userId, userId), isNull(userRecoveryCodes.usedAt)));
      let matchedId: string | null = null;
      for (const row of unused) {
        if (await verifyPassword(row.codeHash, normalized)) {
          matchedId = row.id;
          break;
        }
      }
      if (!matchedId) {
        await db.transaction((tx) => auditEverywhere(tx, info, userId, null, {
          action: "auth.recovery_code_failed",
          outcome: "failure",
          severity: "warning",
        }));
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      const signedIn = await db.transaction(async (tx) => {
        const [burned] = await tx.update(userRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(userRecoveryCodes.id, matchedId), isNull(userRecoveryCodes.usedAt)))
          .returning({ id: userRecoveryCodes.id });
        if (!burned) return null;
        await auditEverywhere(tx, info, userId, burned.id, {
          action: "auth.recovery_code_used",
          outcome: "success",
          severity: "critical",
          changes: { remaining_codes: unused.length - 1, ceremony: "login" },
        });
        return issueUserSession(tx, userId, info);
      });
      if (!signedIn) {
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      return signedIn;
    },

    /** True if the user already has at least one enrolled biometric device. */
    async hasEnrolledBiometrics(userId: string): Promise<boolean> {
      try {
        const rows = await db.select({ id: userBiometrics.id })
          .from(userBiometrics)
          .where(eq(userBiometrics.userId, userId))
          .limit(1);
        return rows.length > 0;
      } catch (err) {
        if (isMissingRelationError(err)) return false;
        throw err;
      }
    },

    // -------------------------------------------------------------- Password reset

    /** Works during a lockout, so nobody can keep a user out by failing on purpose. */
    forgotPassword: (email: string, request: RequestInfo): Promise<void> => evenTiming(async () => {
      const info = seenAs(email, request);
      await limitRateByIp(db, "forgot", info.ip, 20, HOUR);
      await limitRate(db, `forgot:${email}`, 5, HOUR);
      const [user] = await db.select().from(users).where(and(eq(users.email, email), eq(users.status, "active")));
      const token = await db.transaction(async (tx) => {
        const event = { action: "auth.password_reset_requested", outcome: user ? "success" : "failure" } as const;
        if (!user) {
          await audit(tx, info, null, null, event);
          return null;
        }
        const issued = await issueLinkToken(tx, user.id, "password_reset", RESET_LINK_SECONDS);
        await auditEverywhere(tx, info, user.id, null, event);
        return issued;
      });
      if (!token) {
        throw new AppError(404, "account_not_found", "No active account was found for this email address.");
      }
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
        const company = companies.find((c) => c.id === activeOrganizationId);
        const organizationId = company?.id ?? null;
        if (organizationId !== activeOrganizationId) {
          await tx.update(sessions).set({ activeOrganizationId: organizationId }).where(eq(sessions.id, sessionId));
        }
        await audit(tx, info, organizationId, userId, { action: "auth.token_refreshed", outcome: "success", sessionId });
        const accessToken = await newAccessToken({ userId, sessionId, organizationId, ...versionOf(company) });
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

    /** For the v2 enforcement point, which records why a token is refused. Everyone else wants authenticate(). */
    inspect,

    /**
     * Checks the token, the session behind it and the membership's token version, so revoking a session or offboarding
     * someone takes effect at once. A suspended or missing membership is left to authorizeCompany(), which hides the company.
     */
    async authenticate(accessToken: string, ip: string): Promise<AccessClaims> {
      const found = await inspect(accessToken, ip);
      if (!found?.sessionLive) throw notSignedIn();
      const { claims, membership } = found;
      if (membership && (membership.offboardedAt || membership.tokenVersion !== claims.tokenVersion)) throw notSignedIn();
      return claims;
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
      const company = await auditedTransaction(db, claims, info, async (tx) => {
        const target = { targetType: "organization", targetId: organizationId };
        const company = (await companiesOf(tx, claims.userId)).find(({ id }) => id === organizationId);
        if (!company) throw hidden({ reason: "switch_refused", ...target });
        await tx.update(sessions).set({ activeOrganizationId: organizationId }).where(eq(sessions.id, claims.sessionId));
        await audit(tx, info, organizationId, claims.userId, {
          ...target, sessionId: claims.sessionId, action: "auth.organization_switched", outcome: "success",
        });
        return company;
      });
      const accessToken = await newAccessToken({ ...claims, organizationId, ...versionOf(company) });
      return {
        accessToken, expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS, organizationId, ...(claims.visitorIp && { demo: true as const }),
      };
    },

    async me(claims: AccessClaims) {
      return withContext(db, { userId: claims.userId }, async (tx) => {
        const [user] = await tx.select({ id: users.id, email: users.email, name: users.name, avatarUrl: users.avatarUrl })
          .from(users).where(eq(users.id, claims.userId));
        return {
          user: user!, activeOrganizationId: claims.organizationId,
          organizations: (await companiesOf(tx, claims.userId)).map(({ tokenVersion: _, ...company }) => company),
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

    /**
     * Issues a single-use, DB-backed WebAuthn challenge (2-minute TTL) for device biometric
     * enrollment or cryptographic assertion verification.
     */
    async biometricChallenge(claims: AccessClaims, purpose: "enroll" | "verify") {
      const [user] = await db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, claims.userId));
      const enrolled = await db.select({ credentialId: userBiometrics.credentialId })
        .from(userBiometrics)
        .where(eq(userBiometrics.userId, claims.userId));
      if (purpose === "verify" && enrolled.length === 0) {
        throw new AppError(
          409,
          "biometric_not_enrolled",
          "Register Touch ID, Face ID, or Fingerprint in Security settings first, or use a single-use recovery code.",
        );
      }
      const rpId = new URL(appOrigin).hostname;
      const challenge = randomBytes(32).toString("base64url");
      const [created] = await db.insert(biometricChallenges)
        .values({
          userId: claims.userId,
          sessionId: claims.sessionId,
          organizationId: claims.organizationId,
          purpose,
          challenge,
          rpId,
          expiresAt: new Date(Date.now() + 2 * 60 * 1000),
        })
        .returning({ id: biometricChallenges.id });
      return {
        challengeId: created!.id,
        challenge,
        rpId,
        rpName: "Heimdall",
        user: { id: claims.userId, name: user!.email, displayName: user!.name },
        ...(purpose === "verify" ? { allowCredentials: enrolled.map((row) => row.credentialId) } : {}),
      };
    },

    /**
     * Cryptographically verifies a WebAuthn assertion (`navigator.credentials.get`) against the
     * user's server-stored SPKI public key, consumes the single-use challenge atomically, and
     * enforces monotonic signCount clone detection.
     */
    async verifyBiometric(
      claims: AccessClaims,
      input: {
        challengeId: string;
        credentialId: string;
        clientDataJSON: string;
        authenticatorData: string;
        signature: string;
      },
      info: RequestInfo,
    ) {
      const orgMatch = claims.organizationId
        ? eq(biometricChallenges.organizationId, claims.organizationId)
        : isNull(biometricChallenges.organizationId);
      const [consumed] = await db.update(biometricChallenges)
        .set({ usedAt: new Date() })
        .where(and(
          eq(biometricChallenges.id, input.challengeId),
          eq(biometricChallenges.userId, claims.userId),
          eq(biometricChallenges.sessionId, claims.sessionId),
          orgMatch,
          eq(biometricChallenges.purpose, "verify"),
          isNull(biometricChallenges.usedAt),
          gt(biometricChallenges.expiresAt, new Date()),
        ))
        .returning();
      if (!consumed) {
        throw new AppError(403, "biometric_failed", "Biometric challenge expired, invalid, or already used. Try again.");
      }

      const [stored] = await db.select()
        .from(userBiometrics)
        .where(and(eq(userBiometrics.userId, claims.userId), eq(userBiometrics.credentialId, input.credentialId)));
      if (!stored) {
        throw new AppError(403, "biometric_failed", "This biometric device is not registered to your account.");
      }

      let newSignCount: number;
      try {
        ({ newSignCount } = verifyWebAuthnAssertion({
          clientDataJSON: input.clientDataJSON,
          authenticatorData: input.authenticatorData,
          signature: input.signature,
          publicKey: stored.publicKey,
          previousSignCount: stored.signCount,
          expectedChallenge: consumed.challenge,
          expectedOrigin: appOrigin,
          expectedRpId: consumed.rpId,
        }));
      } catch (err) {
        if (err instanceof AppError && err.code === "biometric_clone_suspected") {
          await db.transaction((tx) => auditEverywhere(tx, info, claims.userId, stored.id, {
            action: "auth.biometric_clone_suspected",
            outcome: "denied",
            severity: "critical",
            sessionId: claims.sessionId,
            changes: { device: stored.deviceName, previous_sign_count: stored.signCount },
          }));
        }
        throw err;
      }

      await db.transaction(async (tx) => {
        await tx.update(userBiometrics)
          .set({ signCount: newSignCount, lastUsedAt: new Date() })
          .where(eq(userBiometrics.id, stored.id));
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.biometric_verified",
          outcome: "success",
          sessionId: claims.sessionId,
          changes: { device: stored.deviceName },
        });
      });
      return { biometricToken: await signBiometricToken(jwtKey, claims), expiresIn: BIOMETRIC_LIFETIME_SECONDS };
    },

    /** Good only for the same user, session and company as the access token it is sent with. */
    async hasBiometric(claims: AccessClaims, biometricToken: string): Promise<boolean> {
      const proof = await verifyBiometricToken(jwtKey, biometricToken);
      return proof?.userId === claims.userId && proof.sessionId === claims.sessionId
        && proof.organizationId === claims.organizationId;
    },

    /** Lists the user's registered biometric devices (public keys only; never raw scans). */
    async listBiometrics(claims: AccessClaims) {
      try {
        return await db.select({
          id: userBiometrics.id,
          deviceName: userBiometrics.deviceName,
          createdAt: userBiometrics.createdAt,
          lastUsedAt: userBiometrics.lastUsedAt,
        }).from(userBiometrics)
          .where(eq(userBiometrics.userId, claims.userId))
          .orderBy(desc(userBiometrics.createdAt));
      } catch (err) {
        if (isMissingRelationError(err)) return [];
        throw err;
      }
    },

    /**
     * Saves a user's verified WebAuthn platform biometric SPKI public key on the server.
     * On first enrollment (when no unused recovery codes exist), automatically generates 8
     * single-use Argon2id-hashed recovery codes for cut-finger / dark-room fallback.
     */
    async enrollBiometric(
      claims: AccessClaims,
      input: {
        challengeId: string;
        credentialId: string;
        publicKey: string;
        deviceName: string;
        clientDataJSON: string;
        authenticatorData: string;
      },
      info: RequestInfo,
    ) {
      const orgMatch = claims.organizationId
        ? eq(biometricChallenges.organizationId, claims.organizationId)
        : isNull(biometricChallenges.organizationId);
      const [consumed] = await db.update(biometricChallenges)
        .set({ usedAt: new Date() })
        .where(and(
          eq(biometricChallenges.id, input.challengeId),
          eq(biometricChallenges.userId, claims.userId),
          eq(biometricChallenges.sessionId, claims.sessionId),
          orgMatch,
          eq(biometricChallenges.purpose, "enroll"),
          isNull(biometricChallenges.usedAt),
          gt(biometricChallenges.expiresAt, new Date()),
        ))
        .returning();
      if (!consumed) {
        throw new AppError(403, "biometric_failed", "Biometric challenge expired, invalid, or already used. Try again.");
      }

      const { signCount } = verifyWebAuthnEnrollment({
        clientDataJSON: input.clientDataJSON,
        authenticatorData: input.authenticatorData,
        publicKey: input.publicKey,
        expectedChallenge: consumed.challenge,
        expectedOrigin: appOrigin,
        expectedRpId: consumed.rpId,
      });

      const existingUnused = await db.select({ id: userRecoveryCodes.id })
        .from(userRecoveryCodes)
        .where(and(eq(userRecoveryCodes.userId, claims.userId), isNull(userRecoveryCodes.usedAt)))
        .limit(1);
      const freshCodes = existingUnused.length === 0 ? generateRecoveryCodes() : null;
      const freshHashes = freshCodes
        ? await Promise.all(freshCodes.map((code) => hashPassword(normalizeRecoveryCode(code))))
        : null;

      const deviceName = input.deviceName.trim().slice(0, 80) || "Biometric device";
      const saved = await db.transaction(async (tx) => {
        const rows = await tx.insert(userBiometrics)
          .values({
            userId: claims.userId,
            credentialId: input.credentialId,
            publicKey: input.publicKey,
            signCount,
            deviceName,
            lastUsedAt: new Date(),
          })
          .onConflictDoNothing({ target: userBiometrics.credentialId })
          .returning({
            id: userBiometrics.id,
            deviceName: userBiometrics.deviceName,
            createdAt: userBiometrics.createdAt,
            lastUsedAt: userBiometrics.lastUsedAt,
          });
        if (!rows[0]) return undefined;
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.biometric_enrolled",
          outcome: "success",
          sessionId: claims.sessionId,
          changes: { device: deviceName },
        });
        if (freshHashes) {
          await tx.insert(userRecoveryCodes).values(
            freshHashes.map((codeHash) => ({ userId: claims.userId, codeHash })),
          );
          await audit(tx, info, claims.organizationId, claims.userId, {
            action: "auth.recovery_codes_generated",
            outcome: "success",
            sessionId: claims.sessionId,
            changes: { count: freshHashes.length },
          });
        }
        return rows[0];
      });
      if (!saved) {
        throw new AppError(409, "biometric_exists", "This biometric credential is already registered.");
      }
      return { ...saved, ...(freshCodes ? { recoveryCodes: freshCodes } : {}) };
    },

    async removeBiometric(claims: AccessClaims, biometricId: string, info: RequestInfo): Promise<void> {
      await db.transaction(async (tx) => {
        const [removed] = await tx.delete(userBiometrics)
          .where(and(eq(userBiometrics.id, biometricId), eq(userBiometrics.userId, claims.userId)))
          .returning({ id: userBiometrics.id, deviceName: userBiometrics.deviceName });
        if (!removed) throw notFound();
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.biometric_removed",
          outcome: "success",
          sessionId: claims.sessionId,
          changes: { device: removed.deviceName },
        });
      });
    },

    /** Returns how many single-use recovery codes the user has left. */
    async recoveryCodeSummary(claims: AccessClaims) {
      try {
        const rows = await db.select({ usedAt: userRecoveryCodes.usedAt })
          .from(userRecoveryCodes)
          .where(eq(userRecoveryCodes.userId, claims.userId));
        const remaining = rows.filter((row) => !row.usedAt).length;
        return { total: rows.length, remaining };
      } catch (err) {
        if (isMissingRelationError(err)) return { total: 0, remaining: 0 };
        throw err;
      }
    },

    /** Replaces all existing recovery codes with 8 fresh Argon2id-hashed single-use codes. */
    async regenerateRecoveryCodes(claims: AccessClaims, info: RequestInfo) {
      const codes = generateRecoveryCodes();
      const hashes = await Promise.all(codes.map((code) => hashPassword(normalizeRecoveryCode(code))));
      await db.transaction(async (tx) => {
        await tx.delete(userRecoveryCodes).where(eq(userRecoveryCodes.userId, claims.userId));
        await tx.insert(userRecoveryCodes).values(hashes.map((codeHash) => ({ userId: claims.userId, codeHash })));
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.recovery_codes_generated",
          outcome: "success",
          severity: "warning",
          sessionId: claims.sessionId,
          changes: { count: codes.length, replaced_existing: true },
        });
      });
      return { recoveryCodes: codes };
    },

    /**
     * Emergency fallback when biometrics fail (e.g., cut finger or dark-room Face ID failure).
     * Requires a prior password step-up token, burns one Argon2id recovery code forever, logs a
     * critical alert across all the user's companies, and issues a short-lived biometric token.
     */
    async verifyRecoveryCode(claims: AccessClaims, code: string, info: RequestInfo) {
      await limitRate(db, `recovery:${claims.userId}`, 5, HOUR);
      const normalized = normalizeRecoveryCode(code);
      if (normalized.length < 8) {
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      const unused = await db.select({ id: userRecoveryCodes.id, codeHash: userRecoveryCodes.codeHash })
        .from(userRecoveryCodes)
        .where(and(eq(userRecoveryCodes.userId, claims.userId), isNull(userRecoveryCodes.usedAt)));
      let matchedId: string | null = null;
      for (const row of unused) {
        if (await verifyPassword(row.codeHash, normalized)) {
          matchedId = row.id;
          break;
        }
      }
      if (!matchedId) {
        await db.transaction((tx) => audit(tx, info, claims.organizationId, claims.userId, {
          action: "auth.recovery_code_failed",
          outcome: "failure",
          severity: "warning",
          sessionId: claims.sessionId,
        }));
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      const consumed = await db.transaction(async (tx) => {
        const [burned] = await tx.update(userRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(userRecoveryCodes.id, matchedId), isNull(userRecoveryCodes.usedAt)))
          .returning({ id: userRecoveryCodes.id });
        if (!burned) return false;
        await auditEverywhere(tx, info, claims.userId, burned.id, {
          action: "auth.recovery_code_used",
          outcome: "success",
          severity: "critical",
          sessionId: claims.sessionId,
          changes: { remaining_codes: unused.length - 1 },
        });
        return true;
      });
      if (!consumed) {
        throw new AppError(403, "invalid_recovery_code", "That recovery code is invalid or has already been used.");
      }
      return {
        biometricToken: await signBiometricToken(jwtKey, claims),
        expiresIn: BIOMETRIC_LIFETIME_SECONDS,
        remaining: unused.length - 1,
      };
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
