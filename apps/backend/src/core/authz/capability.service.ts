import { Injectable } from '@nestjs/common';
import { UnitOfWork } from '../database/unit-of-work';
import { Principal } from '../auth/principal';

/**
 * Resolves a staff principal's capabilities from role assignments.
 *
 * Capabilities are read from the database per request rather than baked into
 * the access token. A token can outlive a permission change, and this system
 * suspends and re-scopes staff as a routine operation (ACC-004) — a role
 * change must take effect immediately, not whenever the token happens to
 * expire. The cost is one indexed join; caching can be layered on later if it
 * ever shows up in latency measurements.
 */
@Injectable()
export class CapabilityService {
  constructor(private readonly uow: UnitOfWork) {}

  async listCapabilities(principal: Principal): Promise<string[]> {
    const rows = await this.uow.withTenant({ tenantId: principal.tenantId }, (trx) =>
      trx
        .selectFrom('staff_role')
        .innerJoin('role_capability', 'role_capability.role_id', 'staff_role.role_id')
        .innerJoin('staff_user', 'staff_user.id', 'staff_role.staff_user_id')
        .select('role_capability.capability_key as key')
        .where('staff_role.staff_user_id', '=', principal.id)
        // A suspended or revoked account keeps its role rows but holds no
        // capabilities, so suspension takes effect without unwinding grants.
        .where('staff_user.status', '=', 'ACTIVE')
        .distinct()
        .execute(),
    );
    return rows.map((r) => r.key);
  }

  async hasCapability(principal: Principal, capability: string): Promise<boolean> {
    const capabilities = await this.listCapabilities(principal);
    return capabilities.includes(capability);
  }
}
