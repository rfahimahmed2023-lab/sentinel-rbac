import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { AppError } from "./errors.js";

const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // No 0/O/1/I ambiguity.
export const RECOVERY_CODE_COUNT = 8;

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(12);
    let raw = "";
    for (let j = 0; j < 12; j++) {
      raw += RECOVERY_ALPHABET[bytes[j]! % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function parseClientData(clientDataB64: string): { raw: Buffer; type: unknown; challenge: unknown; origin: unknown } {
  const raw = Buffer.from(clientDataB64, "base64url");
  let parsed: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    parsed = JSON.parse(raw.toString("utf8")) as typeof parsed;
  } catch {
    throw new AppError(400, "biometric_failed", "Invalid biometric client data.");
  }
  return { raw, type: parsed.type, challenge: parsed.challenge, origin: parsed.origin };
}

function verifyAuthDataHeader(authDataB64: string, expectedRpId: string): { authData: Buffer; signCount: number } {
  const authData = Buffer.from(authDataB64, "base64url");
  if (authData.length < 37) {
    throw new AppError(400, "biometric_failed", "Incomplete authenticator data.");
  }
  const expectedRpHash = createHash("sha256").update(expectedRpId).digest();
  if (!timingSafeEqual(authData.subarray(0, 32), expectedRpHash)) {
    throw new AppError(403, "biometric_failed", "Biometric domain mismatch.");
  }
  const flags = authData[32]!;
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  if (!userPresent || !userVerified) {
    throw new AppError(
      403,
      "biometric_failed",
      "Hardware biometric verification (Touch ID, Face ID, Fingerprint, or device PIN) is required.",
    );
  }
  const signCount = authData.readUInt32BE(33);
  return { authData, signCount };
}

/**
 * Verifies a WebAuthn registration (`navigator.credentials.create`) response and confirms the
 * SPKI public key is valid cryptographic material (never raw biometric data).
 */
export function verifyWebAuthnEnrollment(input: {
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): { signCount: number } {
  const clientData = parseClientData(input.clientDataJSON);
  if (
    clientData.type !== "webauthn.create"
    || clientData.challenge !== input.expectedChallenge
    || clientData.origin !== input.expectedOrigin
  ) {
    throw new AppError(403, "biometric_failed", "Biometric registration did not match this site or challenge.");
  }
  const { signCount } = verifyAuthDataHeader(input.authenticatorData, input.expectedRpId);
  try {
    createPublicKey({ key: Buffer.from(input.publicKey, "base64url"), format: "der", type: "spki" });
  } catch {
    throw new AppError(400, "biometric_failed", "Invalid WebAuthn public key format.");
  }
  return { signCount };
}

/**
 * Cryptographically verifies a WebAuthn assertion (`navigator.credentials.get`) signature
 * against the user's server-stored SPKI public key and enforces monotonic signCount.
 */
export function verifyWebAuthnAssertion(input: {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  publicKey: string;
  previousSignCount: number;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): { newSignCount: number } {
  const clientData = parseClientData(input.clientDataJSON);
  if (
    clientData.type !== "webauthn.get"
    || clientData.challenge !== input.expectedChallenge
    || clientData.origin !== input.expectedOrigin
  ) {
    throw new AppError(403, "biometric_failed", "Biometric verification did not match this site or challenge.");
  }
  const { authData, signCount } = verifyAuthDataHeader(input.authenticatorData, input.expectedRpId);

  // Clone detection per WebAuthn Level 2 §7.2: if either counter is non-zero, the new counter MUST strictly advance.
  if ((input.previousSignCount > 0 || signCount > 0) && signCount <= input.previousSignCount) {
    throw new AppError(
      403,
      "biometric_clone_suspected",
      "Biometric security counter anomaly detected. This device key has been blocked for safety.",
    );
  }

  let keyObject: ReturnType<typeof createPublicKey>;
  try {
    keyObject = createPublicKey({ key: Buffer.from(input.publicKey, "base64url"), format: "der", type: "spki" });
  } catch {
    throw new AppError(403, "biometric_failed", "Stored biometric key could not be loaded.");
  }

  const clientDataHash = createHash("sha256").update(clientData.raw).digest();
  const signedPayload = Buffer.concat([authData, clientDataHash]);
  const signatureBytes = Buffer.from(input.signature, "base64url");

  const valid = verify("sha256", signedPayload, keyObject, signatureBytes);
  if (!valid) {
    throw new AppError(403, "biometric_failed", "Biometric cryptographic signature did not match your registered device.");
  }

  return { newSignCount: signCount };
}
