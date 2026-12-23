/** A failure that is safe to show to the caller. Anything else becomes a plain 500. */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 429,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export const invalidCredentials = () =>
  new AppError(401, "invalid_credentials", "The email or password is incorrect.");
export const tooManyAttempts = (seconds: number) =>
  new AppError(429, "too_many_attempts", "Too many attempts. Try again later.", seconds);
export const notSignedIn = () => new AppError(401, "not_signed_in", "Sign in to continue.");
export const invalidLink = () => new AppError(400, "invalid_link", "This link is invalid or has expired.");
export const notFound = () => new AppError(404, "not_found", "Not found.");
