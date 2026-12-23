import type { Context } from "hono";
import { z } from "zod";
import { AppError } from "../auth/errors.js";

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
/**
 * NIST SP 800-63B-4: at least 15 characters when there is no second factor, and no rules about
 * character types. The upper limit bounds the work one request can cause.
 */
export const newPassword = z.string().min(15, "Use at least 15 characters").max(128);
export const anyPassword = z.string().min(1).max(128);
export const token = z.string().min(1).max(128);
export const shortText = z.string().trim().min(1).max(100).regex(/^\P{Cc}*$/u, "Control characters are not allowed");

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
