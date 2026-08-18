import { Module } from '@nestjs/common';
import { TenantHostMiddleware } from './tenant-host.middleware';
import { TenantResolutionService } from './tenant-resolution.service';

@Module({
  providers: [TenantResolutionService, TenantHostMiddleware],
  exports: [TenantResolutionService, TenantHostMiddleware],
})
export class TenancyModule {}
