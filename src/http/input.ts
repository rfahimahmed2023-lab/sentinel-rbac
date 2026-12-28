import type { Context } from "hono";
import { z } from "zod";
import { AppError, notSignedIn } from "../auth/errors.js";

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
/**
 * For new passwords only. Signing in takes any, so an older password keeps working until it is changed.
 * The upper limit bounds the work one request can cause. web/src/ui/field.tsx shows the same rules.
 */
export const newPassword = z.string().min(15, "Use at least 15 characters").max(128)
  .regex(/[A-Z]/, "Add an uppercase letter (A-Z)")
  .regex(/[a-z]/, "Add a lowercase letter (a-z)")
  .regex(/[0-9]/, "Add a number (0-9)")
  .regex(/[^\p{L}\p{M}\p{N}]/u, "Add a special character, such as ! or #");
export const anyPassword = z.string().min(1).max(128);
export const token = z.string().min(1).max(128);
export const isUuid = (value: string | undefined): value is string => z.uuid().safeParse(value).success;
export const pageLimit = z.coerce.number().int().min(1).max(100).default(50);
/** Several lines. No other control characters and no broken surrogates, which PostgreSQL refuses inside JSON. */
export const longText = z.string().trim().min(1).max(2000).regex(/^(?:[^\p{Cc}\p{Cs}]|[\n\t])*$/u, "Control characters are not allowed");
/** Plain dates are refused, because they leave the time zone open. */
export const moment = z.iso.datetime({ offset: true }).transform((text) => new Date(text))
  .pipe(z.date().min(new Date("2000-01-01")).max(new Date("2100-01-01")));
/** Something in the body of a change that has to be there. */
export const notEmpty = (set: object) => Object.keys(set).length > 0;
export const shortText = z.string().trim().min(1).max(100).regex(/^\P{Cc}*$/u, "Control characters are not allowed");

/** The whole data: URL, so the picture itself may have about 48 KB. */
export const MAX_AVATAR_CHARS = 64 * 1024;
const startsLike: Record<string, (bytes: Buffer) => boolean> = {
  webp: (bytes) => bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP",
  jpeg: (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  png: (bytes) => bytes.subarray(0, 8).equals(Buffer.from("\x89PNG\r\n\x1a\n", "latin1")),
};
/**
 * Pixels only. SVG is left out because it can carry scripts, and the first bytes must match the
 * declared type, so nothing else can be stored and served to colleagues under an image's name.
 */
export const avatar = z.string().max(MAX_AVATAR_CHARS, "The picture is too large. Use one below 48 KB").refine((url) => {
  const [, type, data] = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url) ?? [];
  return type !== undefined && data!.length % 4 === 0 && startsLike[type]!(Buffer.from(data!, "base64"));
}, "Use a WebP, JPEG or PNG picture");

export function bearerToken(c: Context): string {
  const [scheme, accessToken] = (c.req.header("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !accessToken) throw notSignedIn();
  return accessToken;
}

function validated<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new AppError(400, "invalid_request", [issue.path.join("."), issue.message].filter(Boolean).join(": "));
}

export const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> =>
{
  // A form on another site can send text, but not JSON, without asking the browser first.
  if (!/^application\/json(;|$)/i.test(c.req.header("content-type") ?? "")) {
    throw new AppError(415, "json_required", "Send the body as application/json.");
  }
  const input: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof AppError) throw error; // The body is too large.
    return undefined;
  });
  return validated(schema, input);
};
/** A parameter sent twice stays a list and fails validation, so nobody can hide a second value behind the first. */
export const query = <T extends z.ZodType>(c: Context, schema: T): z.infer<T> =>
  validated(schema, Object.fromEntries(
    Object.entries(c.req.queries()).map(([name, values]) => [name, values?.length === 1 ? values[0] : values])));
