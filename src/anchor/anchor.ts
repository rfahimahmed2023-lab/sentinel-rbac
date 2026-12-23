/**
 * An anchor is a signed copy of a company's newest audit hash, kept outside the database. Someone
 * who controls the whole database can rebuild a chain that verifies, but cannot change the copy
 * or sign a new one.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Stands for the chain of events that belong to no company. */
export const NO_COMPANY = "00000000-0000-0000-0000-000000000000";

const hash = z.string().regex(/^[0-9a-f]{64}$/);

export const signedAnchor = z.strictObject({
  chainId: z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
  sequence: z.number().int().positive(),
  headHash: hash,
  anchoredAt: z.iso.datetime(),
  /** HMAC-SHA256 with ANCHOR_SECRET, which must never be stored in the database. */
  signature: hash,
});
export type SignedAnchor = z.infer<typeof signedAnchor>;
export type Anchor = Omit<SignedAnchor, "signature">;

const sign = (key: Uint8Array, { chainId, sequence, headHash, anchoredAt }: Anchor) =>
  createHmac("sha256", key).update(JSON.stringify(["sentinel-anchor-v1", chainId, sequence, headHash, anchoredAt])).digest();

export const signAnchor = (key: Uint8Array, anchor: Anchor): SignedAnchor =>
  ({ ...anchor, signature: sign(key, anchor).toString("hex") });

export const isGenuine = (key: Uint8Array, anchor: SignedAnchor): boolean =>
  timingSafeEqual(sign(key, anchor), Buffer.from(anchor.signature, "hex"));

/**
 * Where anchors are kept. Add one by writing these two methods. The database administrators must
 * not be able to change what it holds.
 */
export interface AnchorStore {
  /** Never replaces anything. Saving the same sequence and hash again is not an error; another hash is. */
  append(anchor: SignedAnchor): Promise<void>;
  /** The anchor with the highest sequence. Throws AnchorTampered if the store shows signs of changes. */
  latest(chainId: string): Promise<SignedAnchor | undefined>;
}

/** The store holds something it should not. Any other error means it could not be reached. */
export class AnchorTampered extends Error {}

/** Reads a stored anchor. Anything malformed counts as tampering. */
export function parseAnchor(input: unknown, chainId?: string): SignedAnchor {
  const result = signedAnchor.safeParse(input);
  if (!result.success) throw new AnchorTampered("The store returned something that is not an anchor.");
  if (chainId && result.data.chainId !== chainId) throw new AnchorTampered("The store returned another chain's anchor.");
  return result.data;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AnchorTampered("The store returned something that is not JSON.");
  }
}

export function assertSame(existing: SignedAnchor, anchor: SignedAnchor): void {
  if (existing.headHash !== anchor.headHash) {
    throw new AnchorTampered(`Event ${anchor.sequence} is already anchored with another hash.`);
  }
}
