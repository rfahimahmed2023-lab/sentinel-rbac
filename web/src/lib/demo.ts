import { type ApiClient, ApiError } from "../api/client";
import type { SystemRole } from "../api/types";

/** A public account for a look around. Set only by .env.development, or on purpose for a demo server. Without it there is no demo button. */
export function demoAccount(): { email: string; password: string } | null {
  const { VITE_DEMO_EMAIL: email, VITE_DEMO_PASSWORD: password } = import.meta.env;
  return email && password ? { email, password } : null;
}

export const demoPassword = (): string | null => demoAccount()?.password ?? null;

/** One demo account for each role, from "owner:a@b.example,admin:c@d.example". Empty where there is no demo. */
export function demoAccounts(): { role: SystemRole; email: string }[] {
  const list = demoAccount() && (import.meta.env.VITE_DEMO_ACCOUNTS as string | undefined);
  return (list || "").split(",").filter(Boolean).map((entry) => {
    const [role, email] = entry.split(":");
    return { role: role!.trim() as SystemRole, email: email!.trim() };
  });
}

export async function openDemo(api: ApiClient): Promise<void> {
  await api.signIn(demoAccount()!).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === "invalid_credentials") {
      throw new ApiError(404, "no_demo", "The demo workspace is not set up on this server. Run “npm run demo:seed” in the project folder, then try again.");
    }
    throw error;
  });
}
