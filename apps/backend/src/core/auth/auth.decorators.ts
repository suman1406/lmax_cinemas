import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import { Audience, Principal, TokenType } from './principal';

export const AUDIENCE_KEY = 'lmax:audience';
export const TOKEN_TYPE_KEY = 'lmax:tokenType';
export const PUBLIC_KEY = 'lmax:public';
export const CAPABILITY_KEY = 'lmax:capability';

/**
 * Declares which token audience a controller or handler accepts. The global
 * auth guard denies anything without either @Audience or @Public — routes fail
 * closed, so forgetting the decorator locks a route down instead of exposing
 * it.
 */
export const RequireAudience = (audience: Audience): MethodDecorator & ClassDecorator =>
  SetMetadata(AUDIENCE_KEY, audience);

/** Opts a route out of authentication (public catalogue, login, OTP request). */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_KEY, true);

/** Accepts a restricted MFA challenge token instead of a full access token. */
export const RequireTokenType = (type: TokenType): MethodDecorator & ClassDecorator =>
  SetMetadata(TOKEN_TYPE_KEY, type);

/** Requires a capability grant (spec §1.2: personas differ by capability). */
export const RequireCapability = (capability: string): MethodDecorator & ClassDecorator =>
  SetMetadata(CAPABILITY_KEY, capability);

export interface AuthenticatedRequest extends Request {
  principal?: Principal;
}

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) {
      // Only reachable if a handler asks for a principal on a @Public route.
      throw new Error('No authenticated principal on this request');
    }
    return req.principal;
  },
);
