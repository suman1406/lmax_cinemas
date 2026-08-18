import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { currentContext } from '../context/request-context';
import { AppError } from './app-error';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    correlation_id?: string;
  };
}

/**
 * Single exit point for errors. The envelope carries only a stable code, a
 * safe message and the correlation id — error bodies are part of the
 * visibility surface and must never expose hidden fields or internals
 * (PRD §5.4, §15.1).
 */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('AppExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const correlationId = currentContext()?.correlationId;

    let status = 500;
    let code = 'INTERNAL';
    let message = 'Internal server error';

    if (exception instanceof AppError) {
      status = exception.status;
      code = exception.code;
      message = exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as
        | string
        | { message?: string | string[] };
      const rawMessage = typeof body === 'string' ? body : body.message;
      message = Array.isArray(rawMessage)
        ? rawMessage.join('; ')
        : (rawMessage ?? exception.message);
      code =
        status === 404
          ? 'NOT_FOUND'
          : status === 400
            ? 'VALIDATION_FAILED'
            : `HTTP_${status}`;
    } else {
      this.logger.error(
        `Unhandled exception (correlation_id=${correlationId ?? 'none'})`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const envelope: ErrorEnvelope = {
      error: { code, message, correlation_id: correlationId },
    };
    res.status(status).json(envelope);
  }
}
