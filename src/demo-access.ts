import type { RequestInfo } from "./auth/trail.js";

/**
 * The demo accounts, and nobody else: ".example" is reserved, so no mailbox can exist there and nobody can confirm one.
 * Who signs up with such an address anyway only limits themselves.
 */
export const isDemoEmail = (email: string) => email.endsWith("@heimdall.example");

/** The parts of a browser's name that say which kind it is. The rest is free text, which other visitors would see. */
const DEVICE = /Windows NT|Mac OS X|iPhone|iPad|Android|Linux|(?:Edg|OPR|Chrome|Firefox|Safari)\/\d{1,3}/g;

/** What other visitors of the demo may learn about this one: nothing but the kind of device. */
export const maskVisitor = (info: RequestInfo): RequestInfo =>
  ({ ...info, userAgent: info.userAgent?.match(DEVICE)?.join(" ") ?? null, masked: true });

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether the demo company may go into this database, and for whom. Its password is public, so anywhere but on a
 * developer's machine the seed needs ALLOW_PUBLIC_DEMO=true, and the API switches off every change there (see guardDemo).
 */
export function demoAccess(env: { NODE_ENV?: string | undefined; DATABASE_URL: string; ALLOW_PUBLIC_DEMO?: string | undefined }): "local" | "public" {
  if (env.NODE_ENV !== "production" && LOCAL.has(new URL(env.DATABASE_URL).hostname)) return "local";
  if (env.ALLOW_PUBLIC_DEMO === "true") return "public";
  throw new Error("The demo company has a public password, so it belongs only in a local development database. To show it to the world on purpose, set ALLOW_PUBLIC_DEMO=true.");
}
