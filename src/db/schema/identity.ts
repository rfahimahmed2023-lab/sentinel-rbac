/**
 * People and their credentials. These tables are global, not per company: one person has one
 * login across companies, and sign-in happens before any company is known.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, boolean, check, foreignKey, index, inet, integer, pgEnum, pgTable, text, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { bytea, createdAt, id, timestamptz, updatedAt } from "./shared.js";
import { organizations } from "./tenancy.js";

export const userStatus = pgEnum("user_status", ["active", "disabled"]);
export const userTokenPurpose = pgEnum("user_token_purpose", ["email_verification", "password_reset"]);

export const users = pgTable(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    /** A small picture as a data: URL. The API checks what is inside, and the database holds the shape and size. */
    avatarUrl: text("avatar_url"),
    status: userStatus("status").notNull().default("active"),
    emailVerifiedAt: timestamptz("email_verified_at"),
    /** Set by a password reset. Failed sign-ins before it no longer count towards a lockout. */
    passwordChangedAt: timestamptz("password_changed_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("users_email_key").on(t.email),
    check("users_email_normalized", sql`${t.email} = lower(btrim(${t.email}))`),
    check("users_password_argon2id", sql`${t.passwordHash} like '$argon2id$%'`),
    // \u003B is the semicolon, at which drizzle-kit would cut the statement in two.
    check("users_avatar_small_image", sql`${t.avatarUrl} ~ '^data:image/(webp|jpeg|png)\\u003Bbase64,[A-Za-z0-9+/]+={0,2}$' and octet_length(${t.avatarUrl}) <= 65536`),
  ],
);

/** One signed-in device. Revoking the session kills every refresh token under it. */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** The company new access tokens are issued for. Not a tenant column: a session belongs to a user. */
    activeOrganizationId: uuid("active_organization_id")
      .references((): AnyPgColumn => organizations.id, { onDelete: "set null" }),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    /** Absolute limit. Rotation never extends it. */
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    index("sessions_active_by_user_idx").on(t.userId).where(sql`${t.revokedAt} is null`),
    check("sessions_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    check("sessions_revocation_complete", sql`(${t.revokedAt} is null) = (${t.revokedReason} is null)`),
  ],
);

/** Every refresh token ever issued to a session. Used ones stay, so a replay can be recognised. */
export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: id(),
    sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
    previousTokenId: uuid("previous_token_id"),
    /** SHA-256 of a 256-bit random token. The token itself is never stored. */
    tokenHash: bytea("token_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
  },
  (t) => [
    unique("refresh_tokens_token_hash_key").on(t.tokenHash),
    unique("refresh_tokens_previous_token_key").on(t.previousTokenId),
    foreignKey({
      name: "refresh_tokens_previous_token_fk",
      columns: [t.previousTokenId],
      foreignColumns: [t.id],
    }).onDelete("cascade"),
    index("refresh_tokens_session_idx").on(t.sessionId),
    uniqueIndex("refresh_tokens_one_unused_per_session").on(t.sessionId).where(sql`${t.usedAt} is null`),
    check("refresh_tokens_hash_length", sql`octet_length(${t.tokenHash}) = 32`),
  ],
);

/** Single-use emailed links. */
export const userTokens = pgTable(
  "user_tokens",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    purpose: userTokenPurpose("purpose").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
  },
  (t) => [
    unique("user_tokens_token_hash_key").on(t.tokenHash),
    uniqueIndex("user_tokens_one_unused_per_purpose").on(t.userId, t.purpose).where(sql`${t.usedAt} is null`),
    check("user_tokens_hash_length", sql`octet_length(${t.tokenHash}) = 32`),
  ],
);

/**
 * Every sign-in attempt, for rate limits and lockouts. The email is stored even when no such
 * user exists, so guessing across unknown addresses is visible too.
 */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: id(),
    email: text("email").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    ip: inet("ip").notNull(),
    userAgent: text("user_agent"),
    succeeded: boolean("succeeded").notNull(),
    failureReason: text("failure_reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("login_attempts_by_email_idx").on(t.email, t.createdAt),
    index("login_attempts_failed_by_ip_idx").on(t.ip, t.createdAt).where(sql`not ${t.succeeded}`),
    index("login_attempts_by_user_idx").on(t.userId, t.createdAt),
    check("login_attempts_email_normalized", sql`${t.email} = lower(btrim(${t.email}))`),
    check("login_attempts_reason_on_failure", sql`${t.succeeded} = (${t.failureReason} is null)`),
  ],
);

/** Request counters for public endpoints. In the database so that every app instance shares them. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetsAt: timestamptz("resets_at").notNull(),
});

/**
 * Registered WebAuthn platform biometric public keys (Touch ID, Face ID, Fingerprint, Windows Hello).
 * Raw biometric scans never leave the device hardware enclave.
 */
export const userBiometrics = pgTable(
  "user_biometrics",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull(),
    publicKey: text("public_key").notNull(),
    signCount: integer("sign_count").notNull().default(0),
    deviceName: text("device_name").notNull(),
    createdAt: createdAt(),
    lastUsedAt: timestamptz("last_used_at"),
  },
  (t) => [
    unique("user_biometrics_credential_id_key").on(t.credentialId),
    index("user_biometrics_user_idx").on(t.userId),
  ],
);

/** Single-use Argon2id-hashed recovery codes for cut-finger / dark-room / lost-device fallbacks. */
export const userRecoveryCodes = pgTable(
  "user_recovery_codes",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    createdAt: createdAt(),
    usedAt: timestamptz("used_at"),
  },
  (t) => [
    index("user_recovery_codes_user_idx").on(t.userId),
  ],
);

/** Single-use WebAuthn challenges — atomically consumed on verify to make replay attacks impossible. */
export const biometricChallenges = pgTable(
  "biometric_challenges",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => sessions.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").references(() => organizations.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    challenge: text("challenge").notNull(),
    rpId: text("rp_id").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
  },
  (t) => [
    index("biometric_challenges_user_idx").on(t.userId),
  ],
);
