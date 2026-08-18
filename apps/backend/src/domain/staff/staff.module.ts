import { Module } from '@nestjs/common';
import { StaffAdminController } from '../../http/ops/staff-admin.controller';
import { StaffAuthController } from '../../http/ops/staff-auth.controller';
import { StaffAdminService } from './staff-admin.service';
import { StaffAuthService } from './staff-auth.service';
import { TotpService } from './totp.service';

@Module({
  controllers: [StaffAuthController, StaffAdminController],
  providers: [StaffAuthService, StaffAdminService, TotpService],
  exports: [StaffAuthService, StaffAdminService],
})
export class StaffModule {}
