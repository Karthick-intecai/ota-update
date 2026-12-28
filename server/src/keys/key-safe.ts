import { createPublicKey } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ApiError } from '../http/api-error';

const logger = new Logger('KeySafe');

/**
 * The least an API token needs (server/README.md): make and read app keys, and sign with them.
 * No export, backup, mount or other paths. Transit must already be mounted for such a token.
 */
export const KEY_SAFE_POLICY = `path "transit/keys/app-*" {
  capabilities = ["create", "read", "update"]
}
path "transit/sign/app-*" {
  capabilities = ["update"]
}
`;

/**
 * Every key is used at version 1, the version its public key was recorded (and built into apps)
 * at: an operator's `transit/keys/<name>/rotate` must not change what the key signs with.
 */
const KEY_VERSION = 1;

/** Key types the key safe makes: Ed25519 (React Native) and RSA-2048 (Expo). */
export type SafeKeyType = 'ed25519' | 'rsa-2048';

/**
 * The key safe (managed signing spec): makes signing keys that never leave it, hands out their
 * public halves, and signs bytes. Implemented by OpenBao's transit engine.
 */
export interface KeySafe {
  createKey(name: string, type: SafeKeyType): Promise<void>;
  publicKeyPem(name: string): Promise<string>;
  /** Base64 signature: Ed25519, or RSA PKCS#1 v1.5 over SHA-256. */
  sign(name: string, bytes: Buffer, type: SafeKeyType): Promise<string>;
}

/** The key safe couldn't be reached, timed out, or is overloaded: `503 key_safe_unavailable`. */
export class KeySafeUnavailable extends ApiError {
  readonly detail: string;
  constructor(detail: string) {
    super(
      'key_safe_unavailable',
      503,
      'The signing key safe is not available right now. Nothing was changed; try again shortly.',
    );
    this.detail = detail;
  }
}

/**
 * The key safe answered but refused (bad token, missing key, bad request) or answered nonsense:
 * `500 key_safe_error`. Retrying won't help; the server's key safe setup needs fixing.
 */
export class KeySafeError extends ApiError {
  readonly detail: string;
  readonly upstreamStatus: number | undefined;
  constructor(detail: string, upstreamStatus?: number) {
    super(
      'key_safe_error',
      500,
      'The signing key safe refused the request. Nothing was changed; the server’s key safe setup needs fixing.',
    );
    this.detail = detail;
    this.upstreamStatus = upstreamStatus;
  }
}

/** The transit key of an app's signing key: `app-<app uuid>-<keyId>`. */
export const transitKeyName = (appId: string, keyId: string) => `app-${appId}-${keyId}`;

const TIMEOUT_MS = 5000;

/** OpenBao transit over HTTP. Keys are created non-exportable; export and backup are never used. */
export class HttpKeySafe implements KeySafe {
  private mounted?: Promise<void>;

  constructor(private readonly cfg: { url: string; token: string }) {}

  async createKey(name: string, type: SafeKeyType): Promise<void> {
    await this.mount();
    // Upsert: an existing key of that name is left as it is.
    await this.call('POST', `/v1/transit/keys/${encodeURIComponent(name)}`, {
      type,
      exportable: false,
      allow_plaintext_backup: false,
    });
  }

  async publicKeyPem(name: string): Promise<string> {
    const res = (await this.call('GET', `/v1/transit/keys/${encodeURIComponent(name)}`)) as {
      data: { latest_version: number; keys: Record<string, { public_key: string }> };
    };
    const raw = res.data?.keys?.[String(KEY_VERSION)]?.public_key;
    if (!raw)
      throw fail(new KeySafeError(`key ${name} has no public key at version ${KEY_VERSION}`));
    if (raw.startsWith('-----BEGIN')) {
      return createPublicKey(raw).export({ type: 'spki', format: 'pem' }) as string;
    }
    // Ed25519: the raw 32-byte public key, base64.
    const x = Buffer.from(raw, 'base64').toString('base64url');
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' }).export({
      type: 'spki',
      format: 'pem',
    }) as string;
  }

  async sign(name: string, bytes: Buffer, type: SafeKeyType): Promise<string> {
    const res = (await this.call('POST', `/v1/transit/sign/${encodeURIComponent(name)}`, {
      input: bytes.toString('base64'),
      key_version: KEY_VERSION,
      ...(type === 'rsa-2048' && { signature_algorithm: 'pkcs1v15', hash_algorithm: 'sha2-256' }),
    })) as { data: { signature: string } };
    // "vault:v<version>:<base64>"
    const sig = res.data?.signature?.split(':').pop();
    if (!sig) throw fail(new KeySafeError(`sign ${name}: no signature in the answer`));
    return sig;
  }

  /**
   * Enables the transit engine once (a dev-mode OpenBao starts without it). Already mounted, or a
   * scoped token that may not mount (403): carry on, transit is set up by the operator.
   */
  private mount(): Promise<void> {
    this.mounted ??= this.call('POST', '/v1/sys/mounts/transit', { type: 'transit' }, true).then(
      () => undefined,
      (err: unknown) => {
        if (
          err instanceof KeySafeError &&
          (/already in use/.test(err.detail) || err.upstreamStatus === 403)
        )
          return;
        this.mounted = undefined;
        throw err;
      },
    );
    return this.mounted;
  }

  /** `quiet`: don't log a refusal (the mount probe expects some). */
  private async call(method: string, path: string, body?: object, quiet = false): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.url}${path}`, {
        method,
        headers: {
          'X-Vault-Token': this.cfg.token,
          ...(body && { 'content-type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw fail(new KeySafeUnavailable(`${method} ${path}: ${(err as Error).message}`));
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const detail = `${method} ${path}: ${res.status} ${text.slice(0, 500)}`;
      // Overloaded or down: retryable. Anything else it refused: a setup problem.
      if (res.status === 429 || res.status >= 500) throw fail(new KeySafeUnavailable(detail));
      const err = new KeySafeError(detail, res.status);
      throw quiet ? err : fail(err);
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw fail(new KeySafeError(`${method} ${path}: the answer is not JSON`));
    }
  }
}

/** Logs a key safe failure (its detail never holds the token) and returns it for `throw`. */
function fail<E extends KeySafeUnavailable | KeySafeError>(err: E): E {
  logger.warn(err.detail);
  return err;
}

/** Used when no key safe is configured: every call fails as unavailable. */
export class NoKeySafe implements KeySafe {
  createKey(): Promise<void> {
    return Promise.reject(new KeySafeUnavailable('no key safe configured'));
  }
  publicKeyPem(): Promise<string> {
    return Promise.reject(new KeySafeUnavailable('no key safe configured'));
  }
  sign(): Promise<string> {
    return Promise.reject(new KeySafeUnavailable('no key safe configured'));
  }
}
