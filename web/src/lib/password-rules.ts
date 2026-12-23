/** What the API asks of a new password (src/http/input.ts there), in the same order. */
export const PASSWORD_RULES: readonly { label: string; test: (password: string) => boolean }[] = [
  { label: "At least 15 characters", test: (password) => [...password].length >= 15 },
  { label: "1 uppercase letter (A–Z)", test: (password) => /[A-Z]/.test(password) },
  { label: "1 lowercase letter (a–z)", test: (password) => /[a-z]/.test(password) },
  { label: "1 number (0–9)", test: (password) => /[0-9]/.test(password) },
  { label: "1 special character (!@#$)", test: (password) => /[^\p{L}\p{M}\p{N}]/u.test(password) },
];
