export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** The same message with a layout, for programs that show HTML. */
  html?: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Prints emails, links included. For local development only. */
export const consoleMailer: Mailer = {
  async send(mail) {
    console.log(`\n--- Email to ${mail.to} ---\n${mail.subject}\n\n${mail.text}\n---\n`);
  },
};

export interface Outbox {
  /** Unawaited, so the time an email takes reveals nothing to the caller. Call it after the commit. */
  send(mail: Mail): void;
  /** The token sits after #, which browsers never send to servers, so it stays out of access logs. */
  link(page: string, token: string): string;
}

export const createOutbox = (mailer: Mailer, appOrigin: string): Outbox => ({
  send: (mail) => void mailer.send(mail).catch((error) => console.error("Email could not be sent:", error)),
  link: (page, token) => `${appOrigin}/${page}#token=${token}`,
});
