import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

export const ACCESS_TOKEN_LIFETIME_SECONDS = 15 * 60;
export const STEP_UP_LIFETIME_SECONDS = 5 * 60;
const ISSUER = "sentinel-rbac";
const AUDIENCE = "sentinel-api";

/** What a request may act as. A token is good for one company only. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
  organizationId: string | null;
  /** Set for the shared demo accounts only, on the way in. Many people are behind one of them, so limits count each address. */
  visitorIp?: string;
}

const payloadSchema = z.object({ sub: z.uuid(), sid: z.uuid(), org: z.uuid().nullable() });

function sign(key: Uint8Array, claims: AccessClaims, typ: string, seconds: number): Promise<string> {
  return new SignJWT({ sid: claims.sessionId, org: claims.organizationId })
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
    const { sub, sid, org } = payloadSchema.parse(payload);
    return { userId: sub, sessionId: sid, organizationId: org };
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
