import { createHash } from "node:crypto";

/** "unknown" means the check could not be made. */
export type LeakCheck = (password: string) => Promise<"leaked" | "clear" | "unknown">;

/**
 * Looks a password up in Have I Been Pwned without revealing it: only the first 5 of its hash's 40
 * characters are sent, which hundreds of other leaked passwords share. Padding hides the size of
 * the answer. SHA-1 is what the service uses for lookups. We never store it.
 */
export function createLeakCheck({ fetch = globalThis.fetch, timeoutMs = 2000 }: {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
} = {}): LeakCheck {
  return async (password) => {
    const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
    try {
      const response = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
        headers: { "Add-Padding": "true", "User-Agent": "password-check" },
        redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`answered ${response.status}`);
      // Lines look like SUFFIX:COUNT. A count of 0 is padding.
      const found = (await response.text()).split("\n").map((line) => line.trim().split(":"))
        .find(([suffix]) => suffix === hash.slice(5));
      return Number(found?.[1] ?? 0) > 0 ? "leaked" : "clear";
    } catch (error) {
      console.error("The leaked-password check failed:", error instanceof Error ? error.message : error);
      return "unknown";
    }
  };
}
