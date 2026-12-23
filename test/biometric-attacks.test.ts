import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateRecoveryCodes,
  normalizeRecoveryCode,
  RECOVERY_CODE_COUNT,
  verifyWebAuthnAssertion,
  verifyWebAuthnEnrollment,
} from "../src/auth/webauthn.js";

const ORIGIN = "https://heimdall.example";
const RP_ID = "heimdall.example";
const CHALLENGE = "dGVzdC1jaGFsbGVuZ2UtMzItYnl0ZXMtcmFuZG9t";

function makeDeviceKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spkiDer = publicKey.export({ format: "der", type: "spki" });
  return {
    publicKeyB64: Buffer.from(spkiDer).toString("base64url"),
    privateKey,
  };
}

function makeAuthData(rpId: string, flags: number, signCount: number): Buffer {
  const rpHash = createHash("sha256").update(rpId).digest();
  const buf = Buffer.alloc(37);
  rpHash.copy(buf, 0);
  buf[32] = flags;
  buf.writeUInt32BE(signCount, 33);
  return buf;
}

function makeSignedAssertion(opts: {
  privateKey: ReturnType<typeof makeDeviceKeypair>["privateKey"];
  type?: string;
  challenge?: string;
  origin?: string;
  rpId?: string;
  flags?: number;
  signCount?: number;
}) {
  const clientDataRaw = Buffer.from(JSON.stringify({
    type: opts.type ?? "webauthn.get",
    challenge: opts.challenge ?? CHALLENGE,
    origin: opts.origin ?? ORIGIN,
  }), "utf8");
  const authData = makeAuthData(opts.rpId ?? RP_ID, opts.flags ?? 0x05, opts.signCount ?? 1);
  const clientDataHash = createHash("sha256").update(clientDataRaw).digest();
  const payload = Buffer.concat([authData, clientDataHash]);
  const sig = sign("sha256", payload, opts.privateKey);
  return {
    clientDataJSON: clientDataRaw.toString("base64url"),
    authenticatorData: authData.toString("base64url"),
    signature: sig.toString("base64url"),
  };
}

describe("WebAuthn biometric red-team attack simulations", () => {
  it("1. accepts a genuine enrolled P-256 hardware keypair and advances signCount", () => {
    const ownerDevice = makeDeviceKeypair();
    const enrollClientData = Buffer.from(JSON.stringify({
      type: "webauthn.create",
      challenge: CHALLENGE,
      origin: ORIGIN,
    })).toString("base64url");
    const enrollAuthData = makeAuthData(RP_ID, 0x05, 1).toString("base64url");

    const enrolled = verifyWebAuthnEnrollment({
      clientDataJSON: enrollClientData,
      authenticatorData: enrollAuthData,
      publicKey: ownerDevice.publicKeyB64,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    });
    expect(enrolled.signCount).toBe(1);

    const assertion = makeSignedAssertion({ privateKey: ownerDevice.privateKey, signCount: 2 });
    const verified = verifyWebAuthnAssertion({
      ...assertion,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: enrolled.signCount,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    });
    expect(verified.newSignCount).toBe(2);
  });

  it("2. blocks an attacker using their OWN MacBook Touch ID / iPhone Face ID against the Owner's account", () => {
    const ownerDevice = makeDeviceKeypair();
    const attackerDevice = makeDeviceKeypair();

    const attackerAssertion = makeSignedAssertion({ privateKey: attackerDevice.privateKey, signCount: 5 });
    expect(() => verifyWebAuthnAssertion({
      ...attackerAssertion,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/signature did not match/i);
  });

  it("3. blocks a phishing site with a spoofed origin", () => {
    const ownerDevice = makeDeviceKeypair();
    const phished = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      origin: "https://phishing.example",
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...phished,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/did not match this site or challenge/i);
  });

  it("4. blocks a spoofed RP ID hash inside authenticatorData", () => {
    const ownerDevice = makeDeviceKeypair();
    const spoofedRp = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      rpId: "phishing.example",
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...spoofedRp,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/domain mismatch/i);
  });

  it("5. blocks an assertion without hardware User Verification (UV=0, UP=1)", () => {
    const ownerDevice = makeDeviceKeypair();
    const noUv = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      flags: 0x01,
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...noUv,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/biometric verification.*required/i);
  });

  it("6. blocks a silent background attempt without User Presence (UP=0, UV=1)", () => {
    const ownerDevice = makeDeviceKeypair();
    const noUp = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      flags: 0x04,
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...noUp,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/biometric verification.*required/i);
  });

  it("7. blocks a replayed or tampered challenge", () => {
    const ownerDevice = makeDeviceKeypair();
    const wrongChallenge = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      challenge: "c3RvbGVuLW9sZC1jaGFsbGVuZ2UtcmVwbGF5",
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...wrongChallenge,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/did not match this site or challenge/i);
  });

  it("8. detects and blocks a cloned authenticator when signCount does not strictly advance", () => {
    const ownerDevice = makeDeviceKeypair();
    const cloned = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      signCount: 5,
    });
    expect(() => verifyWebAuthnAssertion({
      ...cloned,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 5,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/counter anomaly/i);
  });

  it("9. blocks ceremony confusion (webauthn.create replayed into assertion verifier)", () => {
    const ownerDevice = makeDeviceKeypair();
    const wrongCeremony = makeSignedAssertion({
      privateKey: ownerDevice.privateKey,
      type: "webauthn.create",
      signCount: 2,
    });
    expect(() => verifyWebAuthnAssertion({
      ...wrongCeremony,
      publicKey: ownerDevice.publicKeyB64,
      previousSignCount: 1,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/did not match this site or challenge/i);
  });

  it("10. rejects malformed non-SPKI public keys on enrollment and generates 8 unique recovery codes", () => {
    const enrollClientData = Buffer.from(JSON.stringify({
      type: "webauthn.create",
      challenge: CHALLENGE,
      origin: ORIGIN,
    })).toString("base64url");
    const enrollAuthData = makeAuthData(RP_ID, 0x05, 0).toString("base64url");

    expect(() => verifyWebAuthnEnrollment({
      clientDataJSON: enrollClientData,
      authenticatorData: enrollAuthData,
      publicKey: Buffer.from("not-a-valid-spki-key").toString("base64url"),
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRpId: RP_ID,
    })).toThrow(/invalid webauthn public key/i);

    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(normalizeRecoveryCode(code.toLowerCase().replace(/-/g, " "))).toBe(code.replace(/-/g, ""));
    }
  });
});
