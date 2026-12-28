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

/** Someone to look around as. The title says what they are in the company. */
export interface DemoPerson { email: string; role: SystemRole; title: string; about: string }

/** The personas of the seeded company that go beyond the four roles, from docs/V2_API_CONTRACT.md. */
const ABOUT: Record<string, string> = {
  fahim: "Sees every department, and asked for the open policy exception", tomas: "Decides Engineering’s expenses and project access",
  demo: "Reads incidents and the audit log, and changes nothing", dev: "Works, submits requests, and runs into the walls",
};
const MORE: DemoPerson[] = [
  { email: "freya@heimdall.example", role: "member", title: "Leadership", about: "The second signature on a policy exception" },
  { email: "sofia@heimdall.example", role: "member", title: "HR Department Admin", about: "Places people, and offboards them at once" },
  { email: "marcus@heimdall.example", role: "member", title: "Finance Department Admin", about: "Decides who may look into Finance, and for how long" },
  { email: "priya@heimdall.example", role: "member", title: "IT Department Admin", about: "Works on security incidents" },
];
const SEEDED = "@heimdall.example"; // Reserved, so no such mailbox can exist.

/** Everyone the demo can be seen as: the accounts of the setting, and the other personas where the seeded company is the demo. */
export function demoPeople(): DemoPerson[] {
  const accounts = demoAccounts().map(({ role, email }) => ({ role, email, title: role[0]!.toUpperCase() + role.slice(1), about: (email.endsWith(SEEDED) && ABOUT[email.split("@")[0]!]) || "" }));
  return accounts.some(({ email }) => email.endsWith(SEEDED)) ? [...accounts, ...MORE] : accounts;
}

export async function openDemo(api: ApiClient, email = demoAccount()!.email): Promise<void> {
  await api.signIn({ email, password: demoPassword()! }).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === "invalid_credentials") {
      throw new ApiError(404, "no_demo", "The demo workspace is not set up on this server. Run “npm run demo:seed” in the project folder, then try again.");
    }
    throw error;
  });
}
