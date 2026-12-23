import { hash, verify, type Options } from "@node-rs/argon2";

/** RFC 9106's recommendation for servers without 2 GiB to spare per hash: 64 MiB, 3 passes, 4 lanes. */
const ARGON2ID: Options = { algorithm: 2, memoryCost: 64 * 1024, timeCost: 3, parallelism: 4, outputLen: 32 };

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON2ID);

const decoy = hashPassword(crypto.randomUUID());

/**
 * Always does one full Argon2id computation. With no stored hash it checks a decoy, so an unknown
 * email takes as long as a wrong password.
 */
export async function verifyPassword(storedHash: string | undefined, password: string): Promise<boolean> {
  const matches = await verify(storedHash ?? (await decoy), password);
  return matches && storedHash !== undefined;
}
