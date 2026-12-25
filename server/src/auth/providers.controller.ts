import { Controller, Get, Inject } from '@nestjs/common';
import type { Config } from '../config';
import { CONFIG } from '../tokens';

export interface ProvidersResponse {
  google: boolean;
  github: boolean;
  emailPassword: true;
}

/** Public: which sign-in methods are on, so the sign-in page shows only those (spec 5.10). */
@Controller('v1/auth/providers')
export class ProvidersController {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  @Get()
  list(): ProvidersResponse {
    return { google: !!this.config.google, github: !!this.config.github, emailPassword: true };
  }
}
