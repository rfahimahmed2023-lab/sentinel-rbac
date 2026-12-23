import { z } from "zod";

const secret = z.string().transform((value) => Buffer.from(value, "base64"))
  .refine((key) => key.length >= 32, "must be at least 32 random bytes in base64. Create one with: openssl rand -base64 32");
const isLocal = (url: string) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const secureUrl = z.url().refine((url) => url.startsWith("https://") || isLocal(url), "must use https outside localhost");

const base = z.object({
  NODE_ENV: z.string().default("development"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: secret,
  /** Signs audit anchors. Keep it away from everyone who can change the database. */
  ANCHOR_SECRET: secret,
  ANCHOR_INTERVAL_MINUTES: z.coerce.number().min(1).max(24 * 60).default(15),
  /** Where the dashboard is served. The only origin allowed to read responses or change anything. */
  APP_ORIGIN: secureUrl.refine((value) => new URL(value).origin === value, "must be an origin, without a path"),
  PORT: z.coerce.number().int().default(3000),
  /** How many reverse proxies you run in front of the app. Wrong values let callers fake their IP address. */
  TRUSTED_PROXIES: z.coerce.number().int().min(0).default(0),
  /** Tries the rules for the public demo on your own machine. A public server always has them. */
  GUARD_DEMO: z.literal("true").optional(),
});

const anchor = z.discriminatedUnion("ANCHOR_STORE", [
  z.object({ ANCHOR_STORE: z.literal("file"), ANCHOR_FILE: z.string().min(1).default("var/anchors.log") }),
  z.object({
    ANCHOR_STORE: z.literal("s3"), ANCHOR_S3_BUCKET: z.string().min(1), ANCHOR_S3_ENDPOINT: secureUrl.optional(),
    ANCHOR_RETENTION_DAYS: z.coerce.number().int().min(1).default(365),
  }),
  z.object({
    ANCHOR_STORE: z.literal("webhook"), ANCHOR_WEBHOOK_URL: secureUrl, ANCHOR_WEBHOOK_TOKEN: z.string().min(16),
  }),
]);

const mail = z.discriminatedUnion("MAIL_TRANSPORT", [
  z.object({ MAIL_TRANSPORT: z.literal("console") }),
  z.object({
    MAIL_TRANSPORT: z.literal("smtp"), MAIL_FROM: z.string().min(3), SMTP_URL: z.url({ protocol: /^smtps?$/ }),
  }),
  z.object({ MAIL_TRANSPORT: z.literal("resend"), MAIL_FROM: z.string().min(3), RESEND_API_KEY: z.string().min(1) }),
]);

const schema = z.preprocess(
  // Empty lines in .env count as not set.
  (env) => {
    const set = Object.fromEntries(Object.entries(env as NodeJS.ProcessEnv).filter(([, value]) => value));
    return {
      ...set, anchor: { ...set, ANCHOR_STORE: set.ANCHOR_STORE ?? "file" },
      mail: { ...set, MAIL_TRANSPORT: set.MAIL_TRANSPORT ?? "console" },
    };
  },
  base.extend({ anchor, mail }).superRefine((config, context) => {
    const refuse = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
    if (config.JWT_SECRET.equals(config.ANCHOR_SECRET)) refuse("ANCHOR_SECRET", "must differ from JWT_SECRET");
    if (config.NODE_ENV !== "production") return;
    if (!config.APP_ORIGIN.startsWith("https://")) refuse("APP_ORIGIN", "must use https in production");
    if (config.anchor.ANCHOR_STORE === "file") refuse("ANCHOR_STORE", "must be s3 or webhook in production");
    if (config.mail.MAIL_TRANSPORT === "console") {
      refuse("MAIL_TRANSPORT", "must be smtp or resend in production: the console transport prints sign-in links");
    }
  }),
);

export type Config = z.infer<typeof schema>;

/** Only a dashboard on localhost may leave its demo accounts open. */
export const guardsDemo = ({ NODE_ENV, APP_ORIGIN, GUARD_DEMO }: Config): boolean =>
  NODE_ENV === "production" || !isLocal(APP_ORIGIN) || GUARD_DEMO === "true";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}
