export interface Mail {
  to: string;
  subject: string;
  text: string;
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
