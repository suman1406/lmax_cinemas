import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentPrincipal,
  RequireAudience,
  RequireCapability,
} from '../../core/auth/auth.decorators';
import { AuthGuard } from '../../core/auth/auth.guard';
import { Principal } from '../../core/auth/principal';
import { CapabilityGuard } from '../../core/authz/capability.guard';
import { StaffAdminService } from '../../domain/staff/staff-admin.service';
import { ChangeStatusDto, InviteStaffDto, SetRoleDto } from './staff-auth.dto';

/**
 * Staff administration (/v1/ops/staff). LMAX admin capability `staff.manage`;
 * listing needs only `staff.read`, which theater managers also hold.
 *
 * Guard order matters: AuthGuard establishes the audience first, so a token
 * from another persona is rejected before any capability is consulted.
 */
@Controller('v1/ops/staff')
@RequireAudience('staff')
@UseGuards(AuthGuard, CapabilityGuard)
export class StaffAdminController {
  constructor(private readonly staff: StaffAdminService) {}

  @Get()
  @RequireCapability('staff.read')
  async list(@CurrentPrincipal() principal: Principal) {
    return this.staff.list(principal.tenantId);
  }

  @Post('invite')
  @RequireCapability('staff.manage')
  async invite(@CurrentPrincipal() principal: Principal, @Body() dto: InviteStaffDto) {
    return this.staff.invite(principal, dto);
  }

  @Patch(':id/activate')
  @RequireCapability('staff.manage')
  async activate(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
  ) {
    return this.staff.changeStatus(principal, id, 'ACTIVE', dto.reason);
  }

  @Patch(':id/suspend')
  @RequireCapability('staff.manage')
  async suspend(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
  ) {
    return this.staff.changeStatus(principal, id, 'SUSPENDED', dto.reason);
  }

  @Patch(':id/revoke')
  @RequireCapability('staff.manage')
  async revoke(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
  ) {
    return this.staff.changeStatus(principal, id, 'REVOKED', dto.reason);
  }

  @Patch(':id/roles')
  @RequireCapability('staff.manage')
  async setRoles(
    @CurrentPrincipal() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetRoleDto,
  ) {
    return this.staff.setRole(principal, id, dto.role_key, dto.location_ids ?? []);
  }
}
