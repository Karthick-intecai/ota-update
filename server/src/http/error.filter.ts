import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiError, type ErrorBody } from './api-error';

/** Codes for the statuses Nest itself raises (an unknown route is its 404, for example). */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  422: 'validation_failed',
  429: 'rate_limited',
};

/**
 * Answers every error from a Nest route in the Global Constraints shape. `ApiError` is sent as is;
 * Nest's own HTTP errors keep their status; anything else is a `500 internal` whose details go to
 * the log, never to the client.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const { status, body } = this.toResponse(exception);
    void reply.status(status).send(body);
  }

  private toResponse(exception: unknown): { status: number; body: ErrorBody } {
    if (exception instanceof ApiError) return { status: exception.status, body: exception.body };
    if (exception instanceof HttpException && exception.getStatus() < 500) {
      const status = exception.getStatus();
      const code = CODE_BY_STATUS[status] ?? 'bad_request';
      return { status, body: { error: { code, message: exception.message } } };
    }
    this.logger.error(
      exception instanceof Error ? (exception.stack ?? exception.message) : exception,
    );
    return {
      status: 500,
      body: { error: { code: 'internal', message: 'Something went wrong on our side.' } },
    };
  }
}
