import { hash, verify, type Options } from "@node-rs/argon2";
import { AppError } from "./errors.js";
import type { LeakCheck } from "./leaked-passwords.js";

/** RFC 9106's recommendation for servers without 2 GiB to spare per hash: 64 MiB, 3 passes, 4 lanes. */
const ARGON2ID: Options = { algorithm: 2, memoryCost: 64 * 1024, timeCost: 3, parallelism: 4, outputLen: 32 };

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON2ID);

/**
 * The only way to accept a new password. When the leak check cannot be made the password is still
 * accepted, so an outage elsewhere cannot stop people signing up or recovering an account.
 * `leakCheck` goes to the audit log, so those passwords can be found later.
 */
export async function hashNewPassword(password: string, isLeaked: LeakCheck) {
  const leakCheck = await isLeaked(password);
  if (leakCheck === "leaked") {
    throw new AppError(400, "password_leaked", "This password has appeared in a data leak. Choose another one.");
  }
  return { passwordHash: await hashPassword(password), leakCheck };
}

const decoy = hashPassword(crypto.randomUUID());

/**
 * Always does one full Argon2id computation. With no stored hash it checks a decoy, so an unknown
 * email takes as long as a wrong password.
 */
export async function verifyPassword(storedHash: string | undefined, password: string): Promise<boolean> {
  const matches = await verify(storedHash ?? (await decoy), password);
  return matches && storedHash !== undefined;
}
