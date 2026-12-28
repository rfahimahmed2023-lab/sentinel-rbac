import { cue } from "./sound";

/** User-facing biometric error that ErrorNote displays directly instead of hiding as a generic failure. */
export class BiometricError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BiometricError";
  }
}

export interface BiometricChallenge {
  challengeId: string;
  challenge: string;
  rpId: string;
  rpName: string;
  user: { id: string; name: string; displayName: string };
  allowCredentials?: string[];
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Human-readable biometric prompt name for the current device. */
export function biometricLabel(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return "Face ID or Touch ID";
  if (/Android/i.test(ua)) return "Fingerprint or Biometrics";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Touch ID";
  if (/Windows/i.test(ua)) return "Windows Hello";
  return "Device Biometrics";
}

/**
 * True when running inside a mobile in-app WebView (e.g., Google app, Instagram, WhatsApp, LinkedIn)
 * where iOS/Android intentionally block WebAuthn / Passkeys for anti-phishing protection.
 */
export function isInAppBrowser(): boolean {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/GSA\/|FBAN|FBAV|Instagram|LinkedInApp|Line\/|MicroMessenger|Snapchat|TikTok|Twitter/i.test(ua)) {
    return true;
  }
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  if (isIOS && /AppleWebKit/i.test(ua) && !/Safari|CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) {
    return true;
  }
  return false;
}

/** True when this browser and device support built-in platform biometrics (Touch ID, Face ID, Fingerprint, Windows Hello). */
export async function isBiometricAvailable(): Promise<boolean> {
  if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/**
 * Registers a new platform biometric keypair (`navigator.credentials.create`) in the device Secure Enclave / TEE.
 * Only the SPKI public key is returned to the server; raw biometric scans never leave the hardware.
 */
export async function runPlatformBiometric(options: BiometricChallenge): Promise<{
  credentialId: string;
  publicKey: string;
  clientDataJSON: string;
  authenticatorData: string;
}> {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new BiometricError("This browser does not support device biometric verification.");
  }
  const userIdBytes = new TextEncoder().encode(options.user.id);
  const userId = new Uint8Array(new ArrayBuffer(userIdBytes.length));
  userId.set(userIdBytes);

  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: fromBase64Url(options.challenge),
        rp: { id: options.rpId, name: options.rpName },
        user: {
          id: userId,
          name: options.user.name,
          displayName: options.user.displayName,
        },
        pubKeyCredParams: [
          { alg: -7, type: "public-key" },
          { alg: -257, type: "public-key" },
        ],
        authenticatorSelection: {
          // "required" (+ requireResidentKey: true) guarantees a true discoverable synced passkey
          // in Apple Passwords / iCloud Keychain & Google Password Manager across Mac and iPhone.
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        attestation: "none",
        timeout: 60_000,
      },
    });
  } catch (caught) {
    if (isInAppBrowser()) {
      throw new BiometricError(
        `Passkeys and ${biometricLabel()} are blocked inside in-app browsers (such as the Google app or Instagram) for security. Open this page in Safari or Chrome instead.`,
      );
    }
    if (caught instanceof DOMException && caught.name === "NotAllowedError") {
      throw new BiometricError(`${biometricLabel()} verification was cancelled or timed out.`);
    }
    throw new BiometricError(`Could not complete ${biometricLabel()} registration on this device.`);
  }

  if (!credential || credential.type !== "public-key") {
    throw new Error("No biometric proof was returned by this device.");
  }
  const pk = credential as PublicKeyCredential;
  const response = pk.response as AuthenticatorAttestationResponse;
  if (typeof response.getAuthenticatorData !== "function" || typeof response.getPublicKey !== "function") {
    throw new Error("This browser version does not expose WebAuthn public keys. Update your browser and try again.");
  }
  const spki = response.getPublicKey();
  if (!spki) {
    throw new Error("This device did not return a valid SPKI public key.");
  }
  return {
    credentialId: toBase64Url(pk.rawId),
    publicKey: toBase64Url(spki),
    clientDataJSON: toBase64Url(response.clientDataJSON),
    authenticatorData: toBase64Url(response.getAuthenticatorData()),
  };
}

/**
 * Cryptographically proves possession of an already-registered biometric passkey via
 * `navigator.credentials.get` (verified server-side against the user's stored SPKI public key).
 * Omitting `transports` lets browsers use synced passkeys (Mac Touch ID <-> iPhone Face ID) as well
 * as cross-device hybrid QR/Bluetooth verification.
 */
export async function runPlatformBiometricAssertion(options: BiometricChallenge): Promise<{
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}> {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new BiometricError("This browser does not support device biometric verification.");
  }
  const allowCredentials: PublicKeyCredentialDescriptor[] = (options.allowCredentials ?? []).map((id) => ({
    id: fromBase64Url(id),
    type: "public-key",
  }));

  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge: fromBase64Url(options.challenge),
        rpId: options.rpId,
        allowCredentials,
        userVerification: "required",
        timeout: 60_000,
      },
    });
  } catch (caught) {
    if (isInAppBrowser()) {
      throw new BiometricError(
        `Passkeys and ${biometricLabel()} are blocked inside in-app browsers (such as the Google app or Instagram) for security. Open this page in Safari or Chrome instead.`,
      );
    }
    if (caught instanceof DOMException && caught.name === "NotAllowedError") {
      throw new BiometricError(
        `No matching ${biometricLabel()} passkey was found on this device (or it was cancelled). On a new device, sign in with a recovery code below and register this device in Security & Sessions.`,
      );
    }
    throw new BiometricError(`Could not complete ${biometricLabel()} verification on this device.`);
  }

  if (!credential || credential.type !== "public-key") {
    throw new Error("No biometric assertion was returned by this device.");
  }
  cue("lock");
  const pk = credential as PublicKeyCredential;
  const response = pk.response as AuthenticatorAssertionResponse;
  return {
    credentialId: toBase64Url(pk.rawId),
    clientDataJSON: toBase64Url(response.clientDataJSON),
    authenticatorData: toBase64Url(response.authenticatorData),
    signature: toBase64Url(response.signature),
  };
}
