import { createPublicKey } from 'node:crypto';
import { ApiError } from '../http/api-error';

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

/** The key safe couldn't be reached or refused the call; becomes `503 key_safe_unavailable`. */
export class KeySafeUnavailable extends ApiError {
  constructor(detail: string) {
    super(
      'key_safe_unavailable',
      503,
      'The signing key safe is not available right now. Nothing was changed; try again shortly.',
    );
    this.detail = detail;
  }
  readonly detail: string;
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
    const raw = res.data.keys[String(res.data.latest_version)]?.public_key;
    if (!raw) throw new KeySafeUnavailable(`key ${name} has no public key`);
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
      ...(type === 'rsa-2048' && { signature_algorithm: 'pkcs1v15', hash_algorithm: 'sha2-256' }),
    })) as { data: { signature: string } };
    // "vault:v<version>:<base64>"
    const sig = res.data.signature.split(':').pop();
    if (!sig) throw new KeySafeUnavailable('empty signature');
    return sig;
  }

  /** Enables the transit engine once (a dev-mode OpenBao starts without it). */
  private mount(): Promise<void> {
    this.mounted ??= this.call('POST', '/v1/sys/mounts/transit', { type: 'transit' }).then(
      () => undefined,
      (err: unknown) => {
        if (err instanceof KeySafeUnavailable && /already in use/.test(err.detail)) return;
        this.mounted = undefined;
        throw err;
      },
    );
    return this.mounted;
  }

  private async call(method: string, path: string, body?: object): Promise<unknown> {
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
      throw new KeySafeUnavailable(`${method} ${path}: ${(err as Error).message}`);
    }
    const text = await res.text();
    if (!res.ok) throw new KeySafeUnavailable(`${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  }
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
