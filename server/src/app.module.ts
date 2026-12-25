import { Module, type DynamicModule } from '@nestjs/common';
import type { Auth } from './auth/auth';
import { ProvidersController } from './auth/providers.controller';
import type { Config } from './config';
import type { Db } from './db/client';
import { HealthController } from './health/health.controller';
import { MeController } from './me/me.controller';
import { SecurityController } from './me/security.controller';
import { AUTH, CONFIG, DB } from './tokens';

export interface AppDeps {
  config: Config;
  db: Db;
  auth: Auth;
}

@Module({})
export class AppModule {
  /** The app with its shared services, built by `createApp`. */
  static forRoot(deps: AppDeps): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, MeController, SecurityController, ProvidersController],
      providers: [
        { provide: CONFIG, useValue: deps.config },
        { provide: DB, useValue: deps.db },
        { provide: AUTH, useValue: deps.auth },
      ],
    };
  }
}
