import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CAPABILITY_KEY, AuthenticatedRequest } from '../auth/auth.decorators';
import { AppError } from '../errors/app-error';
import { CapabilityService } from './capability.service';

export class ForbiddenError extends AppError {
  constructor(code = 'CAPABILITY_DENIED', message = 'Not permitted') {
    super(code, message, 403);
  }
}

/**
 * Enforces @RequireCapability. Runs after AuthGuard, so the audience boundary
 * is already established and this only decides what a legitimate principal of
 * that audience may do.
 *
 * 403 here is correct and does not conflict with the "404 not 403" rule, which
 * is about not revealing whether another tenant's RECORD exists. Refusing a
 * capability leaks nothing about data.
 */
@Injectable()
export class CapabilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly capabilities: CapabilityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string>(CAPABILITY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = req.principal;
    if (!principal) throw new ForbiddenError();
    // Capabilities are granted through staff roles; no other principal type can
    // hold one.
    if (principal.type !== 'STAFF') throw new ForbiddenError();

    const granted = await this.capabilities.hasCapability(principal, required);
    if (!granted) throw new ForbiddenError();
    return true;
  }
}
