/** Passed along when the gate has just opened, so the dashboard fades in out of its light. */
export const REVEAL = { reveal: true };
export const isReveal = (state: unknown) => Boolean((state as typeof REVEAL | null)?.reveal);
