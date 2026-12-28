import { Controller, Get, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Role } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import type { Db } from '../db/client';
import { memberOrgs } from '../db/definer';
import { account, user } from '../db/schema';
import { Ctx, type RequestContext } from '../http/request-context';
import { DB } from '../tokens';

export interface MeResponse {
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    twoFactorEnabled: boolean;
    /** True once the dashboard has offered two-factor setup (it offers it once per account). */
    twoFactorPrompted: boolean;
    /**
     * True when the account has a password: changing two-factor then needs it. Google/GitHub-only
     * accounts change it with a fresh sign-in alone.
     */
    hasPassword: boolean;
  };
  orgs: { slug: string; name: string; role: Role }[];
}

@Controller('v1/me')
export class MeController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * The signed-in user (a session or a personal token) and the organizations they belong to, with
   * their role in each.
   */
  @Get()
  @Requires('user.self')
  async me(@Ctx() ctx: RequestContext): Promise<MeResponse> {
    if (ctx.principal.kind === 'ci') throw new Error('user.self excludes CI tokens');
    const userId = ctx.principal.userId;
    const [row] = await this.db
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        twoFactorPromptedAt: user.twoFactorPromptedAt,
      })
      .from(user)
      .where(eq(user.id, userId));
    const [withPassword] = await this.db
      .select({ id: account.id })
      .from(account)
      .where(
        and(
          eq(account.userId, userId),
          eq(account.providerId, 'credential'),
          isNotNull(account.password),
        ),
      )
      .limit(1);
    const orgs = await memberOrgs(this.db, userId);
    return {
      user: {
        id: row!.id,
        email: row!.email,
        name: row!.name,
        emailVerified: row!.emailVerified,
        twoFactorEnabled: row!.twoFactorEnabled ?? false,
        twoFactorPrompted: row!.twoFactorPromptedAt !== null,
        hasPassword: withPassword !== undefined,
      },
      orgs: orgs.map(({ slug, name, role }) => ({ slug, name, role })),
    };
  }

  /**
   * Records that the dashboard offered two-factor setup, so it is not offered again (in any
   * browser). Keeps the first time.
   */
  @Post('two-factor-prompt')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('user.self')
  async twoFactorPrompted(@Ctx() ctx: RequestContext): Promise<void> {
    if (ctx.principal.kind === 'ci') throw new Error('user.self excludes CI tokens');
    await this.db
      .update(user)
      .set({ twoFactorPromptedAt: new Date() })
      .where(and(eq(user.id, ctx.principal.userId), isNull(user.twoFactorPromptedAt)));
  }
}
