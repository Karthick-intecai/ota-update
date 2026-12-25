import { createTransport } from 'nodemailer';

export interface Mailer {
  send(m: { to: string; subject: string; text: string }): Promise<void>;
}

/**
 * Sends plain-text mail over SMTP (`SMTP_URL`; Mailpit locally). Connects per message, so creating
 * one needs no mail server. `close()` releases the transport.
 */
export function createMailer(smtpUrl: string, from: string): Mailer & { close(): void } {
  const transport = createTransport(smtpUrl);
  return {
    async send(m) {
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    },
    close: () => transport.close(),
  };
}
