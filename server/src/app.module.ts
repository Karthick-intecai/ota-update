import { Module, type DynamicModule, type Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import type { Auth } from './auth/auth';
import { ProvidersController } from './auth/providers.controller';
import { HttpKeySafe, NoKeySafe, type KeySafe } from './keys/key-safe';
import { RequestsController } from './deployments/requests.controller';
import { RequestsService } from './deployments/requests.service';
import { ReleaseRulesController } from './release-rules/release-rules.controller';
import { ReleaseRulesService } from './release-rules/release-rules.service';
import { AuthzGuard } from './authz/authz.guard';
import type { Config } from './config';
import type { Db } from './db/client';
import { HealthController } from './health/health.controller';
import { ReadyController } from './health/ready.controller';
import { ErrorFilter } from './http/error.filter';
import { OpenApiController } from './http/openapi';
import { KeysController } from './keys/keys.controller';
import { RecoveryController } from './recovery/recovery.controller';
import { KeyCertificatesService } from './recovery/key-certificates.service';
import { RecoveryService } from './recovery/recovery.service';
import { KeysService } from './keys/keys.service';
import type { Mailer } from './mail/mailer';
import { MeController } from './me/me.controller';
import { SecurityController } from './me/security.controller';
import { InvitationsController } from './orgs/invitations.controller';
import { InvitationsService } from './orgs/invitations.service';
import { MembersController } from './orgs/members.controller';
import { OrgsController } from './orgs/orgs.controller';
import { OrgsService } from './orgs/orgs.service';
import { AppsController } from './projects/apps.controller';
import { CatalogService } from './projects/catalog.service';
import { ChannelsController } from './projects/channels.controller';
import { ProjectsController } from './projects/projects.controller';
import { DeploymentsController } from './deployments/deployments.controller';
import { DeploymentsService } from './deployments/deployments.service';
import { ReleasesController } from './releases/releases.controller';
import { ReleasesService } from './releases/releases.service';
import { AppDeploymentsController } from './deployments/app-deployments.controller';
import { AssetsController } from './delivery/assets.controller';
import { AssetsService } from './delivery/assets.service';
import { DeviceLimiters, type DeviceLimits } from './delivery/rate-limit';
import { FunnelRecorder } from './funnel/funnel-recorder.service';
import { ExpoController } from './expo/expo.controller';
import { NativeController } from './native/native.controller';
import { EVENT_STORE, type EventStore } from './events/event-store';
import { EventsController } from './events/events.controller';
import { IngestController } from './ingest/ingest.controller';
import { BlobStore } from './storage/blob-store';
import { AUTH, CONFIG, DB, MAILER, KEY_SAFE } from './tokens';
import { CiTokensController } from './tokens/ci-tokens.controller';
import { DeviceController } from './tokens/device.controller';
import { DeviceService } from './tokens/device.service';
import { PersonalTokensController } from './tokens/personal-tokens.controller';

export interface AppDeps {
  config: Config;
  db: Db;
  auth: Auth;
  mailer: Mailer;
  /** Release-file storage. */
  store: BlobStore;
  /** Device-route rate limits (defaults: `DEFAULT_DEVICE_LIMITS`). */
  deviceLimits?: Partial<DeviceLimits>;
  /** Test-only routes registered next to the real ones (under the same guard and filter). */
  extraControllers?: Type[];
  /** The device routes' funnel recorder (tests swap in a failing one). */
  funnel?: FunnelRecorder;
  /** Defaults to OpenBao from `config.keySafe` (none configured: every call is unavailable). */
  keySafe?: KeySafe;
  /** Crash and error event storage (ClickHouse; Phase 3.1 §12). */
  events: EventStore;
}

@Module({})
export class AppModule {
  /** The app with its shared services, built by `createApp`. */
  static forRoot(deps: AppDeps): DynamicModule {
    return {
      module: AppModule,
      // DiscoveryModule lets the OpenAPI document list the routes.
      imports: [DiscoveryModule],
      controllers: [
        HealthController,
        ReadyController,
        MeController,
        SecurityController,
        ProvidersController,
        OrgsController,
        MembersController,
        InvitationsController,
        ProjectsController,
        AppsController,
        ChannelsController,
        ReleaseRulesController,
        KeysController,
        RecoveryController,
        ReleasesController,
        DeploymentsController,
        AppDeploymentsController,
        RequestsController,
        CiTokensController,
        PersonalTokensController,
        DeviceController,
        ExpoController,
        NativeController,
        IngestController,
        EventsController,
        AssetsController,
        AuditController,
        OpenApiController,
        ...(deps.extraControllers ?? []),
      ],
      providers: [
        // Every route passes AuthzGuard; every error leaves through ErrorFilter.
        { provide: APP_GUARD, useClass: AuthzGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: CONFIG, useValue: deps.config },
        { provide: DB, useValue: deps.db },
        { provide: AUTH, useValue: deps.auth },
        { provide: MAILER, useValue: deps.mailer },
        { provide: BlobStore, useValue: deps.store },
        { provide: EVENT_STORE, useValue: deps.events },
        { provide: DeviceLimiters, useValue: new DeviceLimiters(deps.deviceLimits) },
        { provide: FunnelRecorder, useValue: deps.funnel ?? new FunnelRecorder() },
        {
          provide: KEY_SAFE,
          useValue:
            deps.keySafe ??
            (deps.config.keySafe ? new HttpKeySafe(deps.config.keySafe) : new NoKeySafe()),
        },
        OrgsService,
        InvitationsService,
        CatalogService,
        KeysService,
        RecoveryService,
        KeyCertificatesService,
        ReleasesService,
        DeploymentsService,
        ReleaseRulesService,
        RequestsService,
        DeviceService,
        AssetsService,
      ],
    };
  }
}
