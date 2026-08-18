import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthCoreModule } from './core/auth/auth-core.module';
import { validateEnv } from './core/config/env';
import { CorrelationMiddleware } from './core/context/correlation.middleware';
import { DatabaseModule } from './core/database/database.module';
import { HealthModule } from './core/health/health.module';
import { TenancyModule } from './core/tenancy/tenancy.module';
import { TenantHostMiddleware } from './core/tenancy/tenant-host.middleware';
import { CustomersModule } from './domain/customers/customers.module';
import { StaffModule } from './domain/staff/staff.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      // Under vitest the harness injects DATABASE_URL_* via process.env; the
      // developer .env must not leak into tests.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
    }),
    DatabaseModule,
    TenancyModule,
    AuthCoreModule,
    HealthModule,
    CustomersModule,
    StaffModule,
  ],
  providers: [CorrelationMiddleware],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Pipeline order (backend spec §4.1): correlation id first, everywhere.
    consumer.apply(CorrelationMiddleware).forRoutes('{*path}');
    // Host-based tenant resolution covers the customer (/v1), operations
    // (/v1/ops) and scanner surfaces: all of them serve exactly one tenant, and
    // resolving the tenant before authentication is what lets unauthenticated
    // routes (OTP request, staff login) be tenant-scoped at all.
    //
    // /v1/super-admin is excluded: it is cross-tenant by design, runs on the
    // BYPASSRLS role, and takes an explicit tenant_id parameter instead
    // (spec §1.3.5). Requiring a tenant host there would be meaningless.
    consumer
      .apply(TenantHostMiddleware)
      .exclude('v1/super-admin/{*path}')
      .forRoutes('v1/{*path}');
  }
}
