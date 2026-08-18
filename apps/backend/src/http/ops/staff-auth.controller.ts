import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import {
  CurrentPrincipal,
  Public,
  RequireAudience,
  RequireTokenType,
} from '../../core/auth/auth.decorators';
import { AuthGuard } from '../../core/auth/auth.guard';
import { Principal } from '../../core/auth/principal';
import { SessionService } from '../../core/auth/session.service';
import { currentContext } from '../../core/context/request-context';
import { StaffAuthService } from '../../domain/staff/staff-auth.service';
import { RefreshDto } from '../customer/customer-auth.dto';
import { AcceptInviteDto, MfaVerifyDto, StaffLoginDto } from './staff-auth.dto';

/**
 * Staff authentication (/v1/ops/auth, audience "staff").
 *
 * There is deliberately no signup route: ACC-004 makes invitation the only
 * account-creation path, and the absence of the route is the enforcement.
 */
@Controller('v1/ops/auth')
@RequireAudience('staff')
@UseGuards(AuthGuard)
export class StaffAuthController {
  constructor(
    private readonly auth: StaffAuthService,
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

  @Post('invite/accept')
  @Public()
  @HttpCode(200)
  async acceptInvite(@Body() dto: AcceptInviteDto) {
    return this.auth.acceptInvite(this.tenantId(), dto.token, dto.password);
  }

  @Post('login')
  @Public()
  @HttpCode(200)
  async login(@Body() dto: StaffLoginDto, @Req() req: Request) {
    return this.auth.login(
      this.tenantId(),
      'staff',
      dto.email,
      dto.password,
      this.deviceInfo(req),
    );
  }

  /**
   * Both MFA endpoints accept the restricted challenge token from login, not a
   * full access token — the staff member is authenticated by password but not
   * yet by second factor, so they must not hold a token that opens anything
   * else.
   */
  @Post('mfa/enroll')
  @RequireTokenType('mfa')
  @HttpCode(200)
  async enrollMfa(@CurrentPrincipal() principal: Principal) {
    return this.auth.enrollMfa(principal.tenantId, principal.id);
  }

  @Post('mfa/verify')
  @RequireTokenType('mfa')
  @HttpCode(200)
  async verifyMfa(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: MfaVerifyDto,
    @Req() req: Request,
  ) {
    return this.auth.verifyMfa(
      principal.tenantId,
      'staff',
      principal.id,
      dto.code,
      this.deviceInfo(req),
    );
  }

  @Post('refresh')
  @Public()
  @HttpCode(200)
  async refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.sessions.refresh(
      this.tenantId(),
      'staff',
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

  /** ACC-003: profile with roles, tenant and assigned locations. */
  @Get('me')
  async me(@CurrentPrincipal() principal: Principal) {
    return this.auth.profile(principal.tenantId, principal.id);
  }
}
