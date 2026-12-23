import type { ReactNode } from "react";
import { Modal, ModalBody } from "../ui/dialog";

export type Legal = "Privacy" | "Terms";

/** What the software does with data, as the code has it. A company that runs it for customers needs its own legal texts here. */
const SHEETS: Record<Legal, { title: string; intro: string; parts: [string, ReactNode][] }> = {
  Privacy: {
    title: "Privacy", intro: "What Heimdall keeps, and why.",
    parts: [
      ["Your account", "Your name, your email address and, if you add one, a small profile photo. Your password is kept only as an Argon2id hash, which nobody can turn back into the password."],
      ["The audit log", "Each action is recorded with the time, the person, the IP address and the browser it came from. Your company’s Owner, Admins and Auditors can read it. Entries cannot be edited or deleted, because the log would then prove nothing."],
      ["Your browser", "One cookie keeps you signed in, and scripts cannot read it. The browser also remembers whether you prefer the light or the dark theme, and that you have seen the opening animation."],
      ["Protection from abuse", "To slow down password guessing, sign-in attempts are kept with their IP address for 30 days. This also applies to the demo. Members of a company never see that list."],
      ["What is not here", "No analytics, no advertising and no fonts or scripts from other companies. When you choose a password, the first five characters of its hash are compared with a public list of leaked passwords. The password itself is never sent."],
    ],
  },
  Terms: {
    title: "Terms", intro: "The short version of using Heimdall fairly.",
    parts: [
      ["Your workspace", "Whoever creates a workspace is its first Owner, decides who joins, and is responsible for the roles they give."],
      ["Your sign-in", "Keep your password to yourself. What is done with your account is recorded under your name."],
      ["Fair use", "Do not try to reach another company’s data or to overload the service. Refused attempts are logged, and repeated ones are slowed down."],
      ["The demo", "The demo workspace holds invented people and events. Many people share its accounts, so nothing can be changed there. Its log shows other visitors the time and the kind of browser of your visit, but not your IP address."],
    ],
  },
};

export function LegalSheet({ about, onClose }: { about: Legal; onClose: () => void }) {
  const { title, intro, parts } = SHEETS[about];
  return (
    <Modal title={title} shape="drawer" onClose={onClose}>
      <ModalBody className="space-y-7 pb-safe">
        <p className="text-muted">{intro}</p>
        {parts.map(([heading, text]) => <section key={heading} className="space-y-1.5"><h3 className="text-[19px]">{heading}</h3><p className="text-muted">{text}</p></section>)}
      </ModalBody>
    </Modal>
  );
}
