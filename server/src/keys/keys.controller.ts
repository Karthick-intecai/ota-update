import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { KeyCertificatesService, type CertifiedKey } from '../recovery/key-certificates.service';
import { KeysService, type KeyDetails, type KeyView } from './keys.service';

const keyIdField = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
    'Use 1–64 letters, digits, dots, hyphens and underscores, starting with a letter or digit.',
  )
  .default('main');

/** A key the customer holds: its public half (today's body). */
const customerBody = z.object({
  custody: z.literal('customer').default('customer'),
  algorithm: z.enum(['ed25519', 'rsa-v1_5-sha256']),
  keyId: keyIdField,
  // The 16 KB limit is checked by parsePublicKey, with a key-specific code.
  publicKey: z.string(),
});

/** A key the key safe makes and holds; the algorithm follows the app's framework. */
const managedBody = z.strictObject({
  custody: z.literal('managed'),
  // The key safe's key names must also end in a letter, digit or underscore.
  keyId: keyIdField.refine((id) => /[A-Za-z0-9_]$/.test(id), {
    message: 'A managed key ID ends in a letter, digit or underscore.',
  }),
});

const registerBody = z.union([managedBody, customerBody]);

/** React Native: an `otaKeyCertificate` (base64) and its Ed25519 signature. Expo: a chain. */
const certificateBody = z.union([
  z.strictObject({ payload: z.string().min(1).max(4096), signature: z.string().min(1).max(200) }),
  z.strictObject({
    chain: z.array(z.string().max(16_384)).min(1).max(2),
    serial: z.number().int().min(1),
  }),
]);

/**
 * An app's public signing keys (spec 5.6). Registering and retiring need `key.write` (admin and
 * owner; a session must be fresh, a personal token may); every role reads them.
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/keys')
export class KeysController {
  constructor(
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(KeyCertificatesService) private readonly certificates: KeyCertificatesService,
  ) {}

  /**
   * `{ id, algorithm, keyId, status: 'active', custody }`. With `custody: 'managed'` the key safe
   * makes the key (503 `key_safe_unavailable` if it can't); otherwise registers a public key, and a
   * private key is 422 `private_key_rejected`.
   */
  @Post()
  @HttpCode(201)
  @Requires('key.write')
  register(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Body(new ZodPipe(registerBody)) body: z.infer<typeof registerBody>,
  ): Promise<KeyView> {
    if (body.custody === 'managed')
      return this.keys.createManaged(ctx, { project, app }, body.keyId);
    return this.keys.register(ctx, { project, app }, body);
  }

  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<KeyDetails[]> {
    return this.keys.list(ctx, { project, app });
  }

  @Post(':id/retire')
  @HttpCode(200)
  @Requires('key.write')
  retire(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
  ): Promise<KeyView> {
    return this.keys.retire(ctx, { project, app }, id);
  }

  /**
   * A recovery holder vouches for a managed key (recovery keys). A higher serial than any before
   * moves every committed release to this key and retires the app's other managed keys.
   */
  @Post(':id/certificate')
  @HttpCode(200)
  @Requires('recovery.use')
  certify(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
    @Body(new ZodPipe(certificateBody)) body: z.infer<typeof certificateBody>,
  ): Promise<CertifiedKey> {
    return this.certificates.certify(ctx, { project, app }, id, body);
  }
}
