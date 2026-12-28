import { createHash } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { verification } from '../db/schema';

/** The twoFactor plugin names each trusted device `trust-device-<random>`. */
export const TRUST_DEVICE_PREFIX = 'trust-device-';

/**
 * How a trusted device's identifier is stored: hashed like every other verification identifier
 * (SHA-256, base64url), with the prefix kept in front so a user's devices can be found.
 */
export async function hashTrustDeviceIdentifier(identifier: string): Promise<string> {
  return TRUST_DEVICE_PREFIX + createHash('sha256').update(identifier).digest('base64url');
}

/**
 * Better Auth's twoFactor plugin keeps each trusted device as a `verification` row named
 * `trust-device-…` whose value is the user's ID; the browser's signed `trust_device` cookie names
 * it. Deleting the rows makes every such cookie of the user worthless: the next sign-in asks for
 * the code again. Returns how many devices were forgotten.
 */
export async function forgetTrustedDevices(db: Db | Tx, userId: string): Promise<number> {
  const rows = await db
    .delete(verification)
    .where(
      and(eq(verification.value, userId), like(verification.identifier, `${TRUST_DEVICE_PREFIX}%`)),
    )
    .returning({ id: verification.id });
  return rows.length;
}
