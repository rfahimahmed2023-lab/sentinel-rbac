import { createTransport } from "nodemailer";
import type { Mailer } from "../mail.js";

const LOCAL = new Set(["localhost", "127.0.0.1"]);

/** `url` looks like smtps://user:password@host:465, or smtp://…:587 for STARTTLS. */
export function createSmtpMailer({ url, from }: { url: string; from: string }): Mailer {
  const { protocol, hostname } = new URL(url);
  const transport = createTransport({
    url,
    // Without this, a network attacker could strip STARTTLS and read the sign-in links.
    requireTLS: protocol === "smtp:" && !LOCAL.has(hostname),
    disableFileAccess: true, disableUrlAccess: true,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  return {
    async send({ to, subject, text, html }) {
      await transport.sendMail({ from, to: { name: "", address: to }, subject, text, ...(html && { html }) });
    },
  };
}
