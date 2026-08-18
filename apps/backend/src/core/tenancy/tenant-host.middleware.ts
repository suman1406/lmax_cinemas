import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { currentContext } from '../context/request-context';
import { TenantResolutionService } from './tenant-resolution.service';

/**
 * Host-based tenant resolution for the public /v1 surface. An unknown host is
 * rejected before routing (backend spec §1.3.3) — hence a middleware that
 * writes the 404 envelope directly rather than delegating to the router.
 */
@Injectable()
export class TenantHostMiddleware implements NestMiddleware {
  constructor(private readonly resolution: TenantResolutionService) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const tenantId = await this.resolution.resolveHost(req.headers.host);
    if (!tenantId) {
      res.status(404).json({
        error: {
          code: 'TENANT_UNKNOWN_HOST',
          message: 'Unknown host',
          correlation_id: currentContext()?.correlationId,
        },
      });
      return;
    }
    const ctx = currentContext();
    if (ctx) ctx.tenantId = tenantId;
    next();
  }
}
