import { testEnv } from './env';

/** Mailpit's HTTP API (compose service `mail`, web UI and API on OTA_MAIL_UI_PORT). */
const api = (): string => `http://localhost:${testEnv().OTA_MAIL_UI_PORT}/api/v1`;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${api()}${path}`, init);
  if (!res.ok) throw new Error(`Mailpit ${init?.method ?? 'GET'} ${path}: ${res.status}`);
  return (await res.json()) as T;
}

export interface Mail {
  subject: string;
  text: string;
}

export const mailpit = {
  /**
   * The newest message to `email`. Waits up to `timeoutMs` for one to arrive; the server sends
   * mail before it answers, so the wait only covers Mailpit storing it.
   */
  async latestTo(email: string, timeoutMs = 5000): Promise<Mail> {
    const query = encodeURIComponent(`to:"${email}"`);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = await call<{ messages: { ID: string }[] }>(`/search?query=${query}&limit=1`);
      const id = found.messages[0]?.ID;
      if (id) {
        const message = await call<{ Subject: string; Text: string }>(`/message/${id}`);
        return { subject: message.Subject, text: message.Text };
      }
      if (Date.now() > deadline) throw new Error(`No mail to ${email} within ${timeoutMs} ms`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },

  /** How many messages Mailpit holds for `email`. */
  async countTo(email: string): Promise<number> {
    const query = encodeURIComponent(`to:"${email}"`);
    const found = await call<{ messages_count: number }>(`/search?query=${query}`);
    return found.messages_count;
  },

  /** The first URL in `text` whose path starts with `pathPrefix`. Throws when there is none. */
  linkIn(text: string, pathPrefix: string): string {
    for (const [candidate] of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
      if (new URL(candidate).pathname.startsWith(pathPrefix)) return candidate;
    }
    throw new Error(`No link to ${pathPrefix} in:\n${text}`);
  },

  /** Deletes every message. */
  async clear(): Promise<void> {
    const res = await fetch(`${api()}/messages`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`Mailpit DELETE /messages: ${res.status}`);
  },
};
