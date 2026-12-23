/** A failure that is safe to show to the caller. Anything else becomes a plain 500. */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 503,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export interface DenialDetails {
  /** Goes to the audit log only. The caller sees just the message. */
  reason: string;
  targetType?: string;
  targetId?: string;
  [extra: string]: unknown;
}

/** A refused attempt to do something not allowed. Always written to the audit log. */
export class AccessDenied extends AppError {
  constructor(status: 403 | 404 | 409, code: string, message: string, readonly details: DenialDetails) {
    super(status, code, message);
  }
}

export const invalidCredentials = () =>
  new AppError(401, "invalid_credentials", "The email or password is incorrect.");
export const tooManyAttempts = (seconds: number) =>
  new AppError(429, "too_many_attempts", "Too many attempts. Try again later.", seconds);
export const notSignedIn = () => new AppError(401, "not_signed_in", "Sign in to continue.");
export const invalidLink = () => new AppError(400, "invalid_link", "This link is invalid or has expired.");
export const notFound = () => new AppError(404, "not_found", "Not found.");

export const forbidden = (details: DenialDetails) =>
  new AccessDenied(403, "forbidden", "You are not allowed to do this.", details);
export const demoRefusal = (at: { method: string; path: string }) =>
  new AccessDenied(403, "demo_account", "Many people share this demo account, so it can look at everything but change nothing.", {
    reason: "demo_account", ...at,
  });
/** Used for things in other companies too, so the answer never confirms that they exist. */
export const hidden = (details: DenialDetails) => new AccessDenied(404, "not_found", "Not found.", details);
