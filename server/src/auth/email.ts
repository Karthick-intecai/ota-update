/** Email addresses and the messages the sign-in flows send. */

/**
 * The one form an email address is stored, compared and rate-limited in: trimmed and lowercased,
 * so `" User@Example.COM "` and `user@example.com` are the same account.
 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export interface Message {
  subject: string;
  text: string;
}

export function verificationEmail(url: string): Message {
  return {
    subject: 'Verify your email address',
    text: [
      'Confirm this email address to finish creating your OTA account:',
      '',
      url,
      '',
      'The link expires in 24 hours. If you did not sign up, ignore this email.',
    ].join('\n'),
  };
}

export function resetPasswordEmail(url: string): Message {
  return {
    subject: 'Reset your password',
    text: [
      'Someone asked to reset the password of your OTA account. To choose a new one, open:',
      '',
      url,
      '',
      'The link expires in 1 hour and works once. Resetting signs you out everywhere.',
      'If you did not ask for this, ignore this email; your password stays the same.',
    ].join('\n'),
  };
}
