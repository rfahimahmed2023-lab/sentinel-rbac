const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether the demo company may go into this database, and for whom. Its password is public. On a developer's machine every
 * role uses it. Anywhere else the seed needs ALLOW_PUBLIC_DEMO=true, and only the read-only visitor gets the public password.
 */
export function demoAccess(env: { NODE_ENV?: string | undefined; DATABASE_URL: string; ALLOW_PUBLIC_DEMO?: string | undefined }): "local" | "public" {
  if (env.NODE_ENV !== "production" && LOCAL.has(new URL(env.DATABASE_URL).hostname)) return "local";
  if (env.ALLOW_PUBLIC_DEMO === "true") return "public";
  throw new Error("The demo company has a public password, so it belongs only in a local development database. To show it to the world on purpose, set ALLOW_PUBLIC_DEMO=true.");
}
