import { Controller, Get, Inject } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Role } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import type { Db } from '../db/client';
import { memberOrgs } from '../db/definer';
import { user } from '../db/schema';
import { Ctx, type RequestContext } from '../http/request-context';
import { DB } from '../tokens';

export interface MeResponse {
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    twoFactorEnabled: boolean;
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
      })
      .from(user)
      .where(eq(user.id, userId));
    const orgs = await memberOrgs(this.db, userId);
    return {
      user: { ...row!, twoFactorEnabled: row!.twoFactorEnabled ?? false },
      orgs: orgs.map(({ slug, name, role }) => ({ slug, name, role })),
    };
  }
}
