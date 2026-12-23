/** Picks the outside services named in the configuration. */
import type { AnchorStore } from "./anchor/anchor.js";
import { createFileAnchorStore } from "./anchor/file-store.js";
import { createS3AnchorStore } from "./anchor/s3-store.js";
import { createWebhookAnchorStore } from "./anchor/webhook-store.js";
import type { Config } from "./config.js";
import { consoleMailer, type Mailer } from "./mail.js";
import { createResendMailer } from "./mail/resend.js";
import { createSmtpMailer } from "./mail/smtp.js";

export function anchorStoreFor({ anchor, ANCHOR_SECRET }: Config): AnchorStore {
  switch (anchor.ANCHOR_STORE) {
    case "file": return createFileAnchorStore({ path: anchor.ANCHOR_FILE, key: ANCHOR_SECRET });
    case "s3": return createS3AnchorStore({
      bucket: anchor.ANCHOR_S3_BUCKET, endpoint: anchor.ANCHOR_S3_ENDPOINT, retentionDays: anchor.ANCHOR_RETENTION_DAYS,
    });
    case "webhook": return createWebhookAnchorStore({ url: anchor.ANCHOR_WEBHOOK_URL, token: anchor.ANCHOR_WEBHOOK_TOKEN });
  }
}

export function mailerFor({ mail }: Config): Mailer {
  switch (mail.MAIL_TRANSPORT) {
    case "console": return consoleMailer;
    case "smtp": return createSmtpMailer({ url: mail.SMTP_URL, from: mail.MAIL_FROM });
    case "resend": return createResendMailer({ apiKey: mail.RESEND_API_KEY, from: mail.MAIL_FROM });
  }
}
