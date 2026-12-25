import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { OrgsService, type MemberView } from './orgs.service';

const roleBody = z.object({ role: z.enum(['owner', 'admin', 'developer', 'viewer']) });
const transferBody = z.object({ userId: z.string().min(1), demoteSelf: z.boolean().optional() });

@Controller('v1/orgs/:org')
export class MembersController {
  constructor(@Inject(OrgsService) private readonly orgs: OrgsService) {}

  /** `member.read`: every role, never a CI token. */
  @Get('members')
  @Requires('member.read')
  list(@Ctx() ctx: RequestContext): Promise<MemberView[]> {
    return this.orgs.members(ctx);
  }

  /** Needs `member.manage`; the service also asks for `member.manage_admins` around admins. */
  @Patch('members/:userId')
  @Requires('member.manage')
  changeRole(
    @Ctx() ctx: RequestContext,
    @Param('userId') userId: string,
    @Body(new ZodPipe(roleBody)) body: z.infer<typeof roleBody>,
  ): Promise<MemberView> {
    return this.orgs.changeRole(ctx, userId, body.role);
  }

  /**
   * Any member may leave (`member.read` here, which a CI token never has); removing someone else
   * is checked in the service against `member.manage` and, for admins and owners,
   * `member.manage_admins`.
   */
  @Delete('members/:userId')
  @HttpCode(204)
  @Requires('member.read')
  async remove(@Ctx() ctx: RequestContext, @Param('userId') userId: string): Promise<void> {
    await this.orgs.remove(ctx, userId);
  }

  @Post('transfer-ownership')
  @HttpCode(204)
  @Requires('org.transfer')
  async transfer(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(transferBody)) body: z.infer<typeof transferBody>,
  ): Promise<void> {
    await this.orgs.transferOwnership(ctx, body.userId, body.demoteSelf ?? false);
  }
}
