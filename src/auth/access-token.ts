import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

export const ACCESS_TOKEN_LIFETIME_SECONDS = 15 * 60;
export const STEP_UP_LIFETIME_SECONDS = 5 * 60;
export const BIOMETRIC_LIFETIME_SECONDS = 2 * 60;
const ISSUER = "sentinel-rbac";
const AUDIENCE = "sentinel-api";

/** What a request may act as. A token is good for one company only. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
  organizationId: string | null;
  /** The membership's token_version when the token was issued. Always set on the way in. */
  tokenVersion?: number;
  /** Set for the shared demo accounts only, on the way in. Many people are behind one of them, so limits count each address. */
  visitorIp?: string;
}

/** A token without a version is from before there were any, so it counts as the first one and dies with it. */
const payloadSchema = z.object({
  sub: z.uuid(), sid: z.uuid(), org: z.uuid().nullable(), ver: z.number().int().min(1).default(1),
});
const biometricChallengeSchema = payloadSchema.extend({
  ch: z.string().min(16).max(128),
  rp: z.string().min(1).max(255),
});

function sign(key: Uint8Array, claims: AccessClaims, typ: string, seconds: number, extra: Record<string, unknown> = {}): Promise<string> {
  return new SignJWT({ sid: claims.sessionId, org: claims.organizationId, ver: claims.tokenVersion, ...extra })
    .setProtectedHeader({ alg: "HS256", typ })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${seconds}s`)
    .sign(key);
}

/** Returns undefined for any token this server did not issue for this purpose, or that has expired. */
async function verify(key: Uint8Array, token: string, typ: string): Promise<AccessClaims | undefined> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"], // Pinned, so a token cannot choose "none" or another algorithm.
      typ, // Keeps access and step-up tokens from standing in for each other.
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: ["exp"],
    });
    const { sub, sid, org, ver } = payloadSchema.parse(payload);
    return { userId: sub, sessionId: sid, organizationId: org, tokenVersion: ver };
  } catch {
    return undefined;
  }
}

export const signAccessToken = (key: Uint8Array, claims: AccessClaims) =>
  sign(key, claims, "at+jwt", ACCESS_TOKEN_LIFETIME_SECONDS);
export const verifyAccessToken = (key: Uint8Array, token: string) => verify(key, token, "at+jwt");

/** Proof of a fresh password check. */
export const signStepUpToken = (key: Uint8Array, claims: AccessClaims) =>
  sign(key, claims, "step-up+jwt", STEP_UP_LIFETIME_SECONDS);
export const verifyStepUpToken = (key: Uint8Array, token: string) => verify(key, token, "step-up+jwt");

/** Short-lived WebAuthn challenge bound to the user, session, company, and RP ID. */
export const signBiometricChallengeToken = (key: Uint8Array, claims: AccessClaims, challenge: string, rpId: string) =>
  sign(key, claims, "biometric-challenge+jwt", BIOMETRIC_LIFETIME_SECONDS, { ch: challenge, rp: rpId });

export async function verifyBiometricChallengeToken(
  key: Uint8Array, token: string,
): Promise<(AccessClaims & { challenge: string; rpId: string }) | undefined> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      typ: "biometric-challenge+jwt",
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: ["exp"],
    });
    const { sub, sid, org, ch, rp } = biometricChallengeSchema.parse(payload);
    return { userId: sub, sessionId: sid, organizationId: org, challenge: ch, rpId: rp };
  } catch {
    return undefined;
  }
}

/** Proof of a fresh platform biometric (Touch ID / Face ID / Fingerprint / Windows Hello) verification. */
export const signBiometricToken = (key: Uint8Array, claims: AccessClaims) =>
  sign(key, claims, "biometric+jwt", BIOMETRIC_LIFETIME_SECONDS);
export const verifyBiometricToken = (key: Uint8Array, token: string) => verify(key, token, "biometric+jwt");

const mfaPendingSchema = z.object({ sub: z.uuid() });

/** Short-lived token proving password passed; user must now complete biometric or recovery MFA before a session is issued. */
export function signMfaPendingToken(key: Uint8Array, userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256", typ: "mfa-pending+jwt" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${BIOMETRIC_LIFETIME_SECONDS}s`)
    .sign(key);
}

export async function verifyMfaPendingToken(key: Uint8Array, token: string): Promise<string | undefined> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      typ: "mfa-pending+jwt",
      issuer: ISSUER,
      audience: AUDIENCE,
      requiredClaims: ["exp"],
    });
    return mfaPendingSchema.parse(payload).sub;
  } catch {
    return undefined;
  }
}
