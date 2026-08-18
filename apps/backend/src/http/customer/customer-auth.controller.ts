import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../../core/auth/auth.guard';
import {
  CurrentPrincipal,
  Public,
  RequireAudience,
} from '../../core/auth/auth.decorators';
import { Principal } from '../../core/auth/principal';
import { SessionService } from '../../core/auth/session.service';
import { currentContext } from '../../core/context/request-context';
import { CustomerAuthService } from '../../domain/customers/customer-auth.service';
import { OtpRequestDto, OtpVerifyDto, RefreshDto } from './customer-auth.dto';

/**
 * Customer authentication (/v1, audience "customer").
 *
 * Tenant comes from the request host (TenantHostMiddleware) because these
 * routes are unauthenticated — there is no token to carry a tenant claim yet.
 */
@Controller('v1/auth')
@RequireAudience('customer')
@UseGuards(AuthGuard)
export class CustomerAuthController {
  constructor(
    private readonly auth: CustomerAuthService,
    private readonly sessions: SessionService,
  ) {}

  private tenantId(): string {
    const tenantId = currentContext()?.tenantId;
    if (!tenantId) throw new Error('Tenant not resolved');
    return tenantId;
  }

  private deviceInfo(req: Request): Record<string, unknown> {
    return { user_agent: req.headers['user-agent'] ?? null, ip: req.ip ?? null };
  }

  @Post('otp/request')
  @Public()
  @HttpCode(200)
  async requestOtp(@Body() dto: OtpRequestDto): Promise<{ expires_in: number }> {
    return this.auth.requestOtp(this.tenantId(), dto.kind, dto.identifier);
  }

  @Post('otp/verify')
  @Public()
  @HttpCode(200)
  async verifyOtp(@Body() dto: OtpVerifyDto, @Req() req: Request) {
    return this.auth.verifyOtp(
      this.tenantId(),
      dto.kind,
      dto.identifier,
      dto.code,
      this.deviceInfo(req),
    );
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  async refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    // Public because the expired access token is not presented here; the
    // refresh token itself is the credential.
    return this.sessions.refresh(
      this.tenantId(),
      'customer',
      dto.refresh_token,
      this.deviceInfo(req),
    );
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentPrincipal() principal: Principal): Promise<void> {
    await this.sessions.revokeSession(
      principal.tenantId,
      principal.id,
      principal.sessionId!,
      'logout',
    );
  }
}
