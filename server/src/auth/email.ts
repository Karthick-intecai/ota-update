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

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', github: 'GitHub' };

/**
 * To the owner of an existing user that signs in only with Google or GitHub (`providers`), after
 * someone tried to sign up with a password for its email (spec 5.1). Nothing was created or merged.
 */
export function existingAccountEmail(providers: string[], dashboardUrl: string): Message {
  const names = [...new Set(providers)].sort().map((p) => PROVIDER_NAMES[p] ?? p);
  const via = names.join(' or ');
  return {
    subject: 'You already have an OTA account',
    text: [
      `Someone tried to create an OTA account with a password for this email address. It already`,
      `has an account, which signs in with ${via}. No new account was created and nothing changed.`,
      '',
      `To sign in, use ${via}. To use a password as well, choose one with Forgot password:`,
      '',
      `${dashboardUrl}/forgot-password`,
      '',
      'If this was not you, ignore this email.',
    ].join('\n'),
  };
}
