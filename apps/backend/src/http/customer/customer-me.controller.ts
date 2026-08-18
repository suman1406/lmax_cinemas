import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../core/auth/auth.guard';
import { CurrentPrincipal, RequireAudience } from '../../core/auth/auth.decorators';
import { Principal } from '../../core/auth/principal';
import { SessionService } from '../../core/auth/session.service';
import { NotFoundError } from '../../core/errors/app-error';
import { CustomerService } from '../../domain/customers/customer.service';
import { UpdateProfileDto } from './customer-auth.dto';

/** Authenticated customer self-service (/v1/me, audience "customer"). */
@Controller('v1/me')
@RequireAudience('customer')
@UseGuards(AuthGuard)
export class CustomerMeController {
  constructor(
    private readonly customers: CustomerService,
    private readonly sessions: SessionService,
  ) {}

  @Get()
  async me(@CurrentPrincipal() principal: Principal) {
    return this.customers.getProfile(principal.tenantId, principal.id);
  }

  @Patch()
  async updateMe(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.customers.updateProfile(principal.tenantId, principal.id, dto);
  }

  @Get('identifiers')
  async identifiers(@CurrentPrincipal() principal: Principal) {
    return this.customers.listIdentifiers(principal.tenantId, principal.id);
  }

  @Get('sessions')
  async sessionList(@CurrentPrincipal() principal: Principal) {
    const rows = await this.sessions.listActiveSessions(principal.tenantId, principal.id);
    return rows.map((row) => ({
      ...row,
      // Lets the UI mark "this device" without exposing any token material.
      is_current: row.id === principal.sessionId,
    }));
  }

  /** ACC-006: revoke a specific session. */
  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    const revoked = await this.sessions.revokeSession(principal.tenantId, principal.id, id);
    // Someone else's session id is reported exactly like a non-existent one.
    if (!revoked) throw new NotFoundError();
  }
}
