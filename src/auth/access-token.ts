import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

export const ACCESS_TOKEN_LIFETIME_SECONDS = 15 * 60;
const ISSUER = "sentinel-rbac";
const AUDIENCE = "sentinel-api";

/** What a request may act as. A token is good for one company only. */
export interface AccessClaims {
  userId: string;
  sessionId: string;
  organizationId: string | null;
}

const payloadSchema = z.object({ sub: z.uuid(), sid: z.uuid(), org: z.uuid().nullable() });

export function signAccessToken(key: Uint8Array, claims: AccessClaims): Promise<string> {
  return new SignJWT({ sid: claims.sessionId, org: claims.organizationId })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_LIFETIME_SECONDS}s`)
    .sign(key);
}

/** Returns undefined for any token this server did not issue, or that has expired. */
export async function verifyAccessToken(key: Uint8Array, token: string): Promise<AccessClaims | undefined> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"], // Pinned, so a token cannot choose "none" or another algorithm.
      typ: "at+jwt",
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
