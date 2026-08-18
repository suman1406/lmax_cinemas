import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { sql } from 'kysely';
import { currentContext } from '../context/request-context';
import { UnitOfWork } from '../database/unit-of-work';
import { AppError } from '../errors/app-error';
import {
  AUDIENCE_KEY,
  AuthenticatedRequest,
  PUBLIC_KEY,
  TOKEN_TYPE_KEY,
} from './auth.decorators';
import { Audience, Principal, TokenType } from './principal';
import { TokenService } from './token.service';

export class UnauthorizedError extends AppError {
  constructor(code = 'UNAUTHENTICATED', message = 'Authentication required') {
    super(code, message, 401);
  }
}

/**
 * Authenticates the request and pins the tenant context for everything
 * downstream.
 *
 * Audience is resolved and enforced FIRST (spec §1.2): a customer token
 * presented to an operations route is rejected here, before any capability
 * check runs, so a misconfigured capability can never widen access across
 * personas.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly uow: UnitOfWork,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];

    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const audience = this.reflector.getAllAndOverride<Audience>(AUDIENCE_KEY, targets);
    // Fail closed: a route with neither @Public nor @RequireAudience is denied
    // rather than silently exposed.
    if (!audience) throw new UnauthorizedError();

    const tokenType =
      this.reflector.getAllAndOverride<TokenType>(TOKEN_TYPE_KEY, targets) ?? 'access';

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedError();

    const claims = this.tokens.verify(header.slice(7).trim(), audience, tokenType);
    if (!claims) throw new UnauthorizedError();

    // Defence in depth: on host-resolved surfaces the tenant in the token must
    // match the tenant the hostname resolved to. A token from tenant A replayed
    // against tenant B's hostname is rejected even though its signature is
    // valid.
    const ctx = currentContext();
    if (ctx?.tenantId && ctx.tenantId !== claims.tid) {
      throw new UnauthorizedError('TENANT_MISMATCH', 'Token is not valid for this host');
    }

    const principal: Principal = {
      type: claims.pt,
      id: claims.sub,
      tenantId: claims.tid,
      audience,
      sessionId: claims.sid,
      locationIds: claims.loc,
      staffKind: claims.knd,
    };

    // Access tokens are stateless, so revocation would otherwise lag by the
    // token TTL. PRD §12 requires a stolen staff device to lose access on
    // revocation, and ACC-006 lets users kill a session, so an active-session
    // check runs per request. Cost is one indexed lookup inside the
    // transaction this request already opens for RLS.
    if (tokenType === 'access') {
      if (!principal.sessionId) throw new UnauthorizedError();
      await this.assertSessionActive(principal);
    }

    req.principal = principal;
    if (ctx) {
      ctx.tenantId = principal.tenantId;
      ctx.locationIds = principal.locationIds;
    }
    return true;
  }

  private async assertSessionActive(principal: Principal): Promise<void> {
    // Liveness is decided entirely in SQL against the database clock, so the
    // check cannot disagree with itself when app and database clocks drift.
    const session = await this.uow.withTenant({ tenantId: principal.tenantId }, (trx) =>
      trx
        .selectFrom('session')
        .select('id')
        .where('id', '=', principal.sessionId!)
        .where('principal_id', '=', principal.id)
        .where('revoked_at', 'is', null)
        .where(sql<boolean>`expires_at > now()`)
        .executeTakeFirst(),
    );
    if (!session) {
      throw new UnauthorizedError('SESSION_INVALID', 'Session is no longer valid');
    }
  }
}
