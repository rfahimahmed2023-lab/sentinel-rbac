import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().transform((value) => Buffer.from(value, "base64"))
    .refine((key) => key.length >= 32, "must be at least 32 random bytes in base64. Create one with: openssl rand -base64 32"),
  /** Where the dashboard is served. The only origin allowed to use the refresh cookie. */
  APP_ORIGIN: z.url().refine((value) => new URL(value).origin === value, "must be an origin, without a path"),
  PORT: z.coerce.number().int().default(3000),
  /** How many reverse proxies you run in front of the app. Wrong values let callers fake their IP address. */
  TRUSTED_PROXIES: z.coerce.number().int().min(0).default(0),
}).refine(
  ({ APP_ORIGIN }) => APP_ORIGIN.startsWith("https://") || new URL(APP_ORIGIN).hostname === "localhost",
  { path: ["APP_ORIGIN"], message: "must use https outside localhost" },
);

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}
