import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { CapabilityGuard } from '../authz/capability.guard';
import { CapabilityService } from '../authz/capability.service';
import { CryptoService } from '../crypto/crypto.service';
import { LogMessagingAdapter } from '../messaging/log-messaging.adapter';
import { MESSAGING_PORT } from '../messaging/messaging.port';
import { AuthGuard } from './auth.guard';
import { SessionService } from './session.service';
import { TokenService } from './token.service';

/**
 * Cross-cutting authentication and authorisation providers.
 *
 * Guards are exported rather than registered globally with APP_GUARD, and are
 * applied per controller with @UseGuards. Registering them globally would put
 * them ahead of the tenant-resolution middleware ordering assumptions and would
 * also cover /health; explicit application keeps the pipeline order in
 * spec §4.1 visible at each route group.
 */
@Global()
@Module({
  providers: [
    CryptoService,
    TokenService,
    SessionService,
    CapabilityService,
    AuditService,
    AuthGuard,
    CapabilityGuard,
    LogMessagingAdapter,
    { provide: MESSAGING_PORT, useExisting: LogMessagingAdapter },
  ],
  exports: [
    CryptoService,
    TokenService,
    SessionService,
    CapabilityService,
    AuditService,
    AuthGuard,
    CapabilityGuard,
    LogMessagingAdapter,
    MESSAGING_PORT,
  ],
})
export class AuthCoreModule {}
