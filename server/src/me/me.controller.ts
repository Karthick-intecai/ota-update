import { Controller, Get, Inject, Req } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Auth } from '../auth/auth';
import { requireVerifiedSession } from '../auth/session';
import type { Db } from '../db/client';
import { memberOrgs, type Role } from '../db/definer';
import { user } from '../db/schema';
import { AUTH, DB } from '../tokens';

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
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** The signed-in user and the organizations they belong to, with their role in each. */
  @Get()
  async me(@Req() req: FastifyRequest): Promise<MeResponse> {
    const session = await requireVerifiedSession(this.auth, req.headers);
    const [row] = await this.db
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
      })
      .from(user)
      .where(eq(user.id, session.user.id));
    const orgs = await memberOrgs(this.db, session.user.id);
    return {
      user: { ...row!, twoFactorEnabled: row!.twoFactorEnabled ?? false },
      orgs: orgs.map(({ slug, name, role }) => ({ slug, name, role })),
    };
  }
}
