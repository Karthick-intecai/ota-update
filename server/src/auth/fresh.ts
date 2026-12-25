/** How long a sign-in counts as recent for sensitive actions (spec 5.1, threat T2): 15 minutes. */
export const FRESH_SIGN_IN_SEC = 15 * 60;

/**
 * Whether a session was created within the last 15 minutes (900 s). A session is created by a
 * completed sign-in, including the two-factor code when two-factor is on; sliding renewal moves
 * its expiry, never its creation time.
 */
export function isFresh(session: { createdAt: Date }, now: Date = new Date()): boolean {
  return now.getTime() - session.createdAt.getTime() < FRESH_SIGN_IN_SEC * 1000;
}
