import { Controller, Get } from '@nestjs/common';
import { Public } from '../authz/requires.decorator';
import { version } from '../../package.json';

export interface HealthResponse {
  status: 'ok';
  service: 'ota-server';
  version: string;
}

/** Liveness only: never touches the database or other dependencies. */
@Controller('health')
export class HealthController {
  @Get()
  @Public()
  check(): HealthResponse {
    return { status: 'ok', service: 'ota-server', version };
  }
}
