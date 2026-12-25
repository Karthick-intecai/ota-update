import { hash, verify, type Algorithm, type Options } from '@node-rs/argon2';

/**
 * argon2id with the OWASP-recommended parameters: 19 MiB memory, 2 passes, 1 thread. The
 * parameters live in each hash (PHC string), so raising them later still verifies old hashes.
 */
const OPTIONS: Options = {
  // Algorithm.Argon2id: a const enum that the package does not emit at runtime, so the value.
  algorithm: 2 as Algorithm,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

/** False for a wrong password and for a malformed or non-argon2 hash. */
export async function verifyPassword(data: { hash: string; password: string }): Promise<boolean> {
  try {
    return await verify(data.hash, data.password);
  } catch {
    return false;
  }
}
