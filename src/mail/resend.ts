import type { Mailer } from "../mail.js";

export function createResendMailer({ apiKey, from, fetch = globalThis.fetch }: {
  apiKey: string;
  from: string;
  fetch?: typeof globalThis.fetch;
}): Mailer {
  return {
    async send({ to, subject, text, html }) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, text, ...(html && { html }) }),
      });
      // The body is left out, because it can repeat the address.
      if (!response.ok) throw new Error(`Resend answered ${response.status}.`);
    },
  };
}
