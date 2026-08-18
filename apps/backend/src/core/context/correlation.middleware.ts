import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { uuidv7 } from 'uuidv7';
import { requestContext } from './request-context';

const CORRELATION_HEADER = 'x-correlation-id';
const SAFE_ID = /^[\w.-]{8,64}$/;

@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.header(CORRELATION_HEADER);
    const correlationId =
      incoming && SAFE_ID.test(incoming) ? incoming : uuidv7();
    res.setHeader(CORRELATION_HEADER, correlationId);
    requestContext.run({ correlationId }, () => next());
  }
}
