import { Injectable } from '@nestjs/common';
import { UnitOfWork } from '../../core/database/unit-of-work';
import { NotFoundError } from '../../core/errors/app-error';

export interface CustomerProfile {
  id: string;
  display_name: string | null;
  status: string;
  created_at: Date;
}

@Injectable()
export class CustomerService {
  constructor(private readonly uow: UnitOfWork) {}

  async getProfile(tenantId: string, customerId: string): Promise<CustomerProfile> {
    const row = await this.uow.withTenant({ tenantId }, (trx) =>
      trx
        .selectFrom('customer')
        .select(['id', 'display_name', 'status', 'created_at'])
        .where('id', '=', customerId)
        .executeTakeFirst(),
    );
    if (!row) throw new NotFoundError();
    return row as CustomerProfile;
  }

  async updateProfile(
    tenantId: string,
    customerId: string,
    input: { display_name?: string },
  ): Promise<CustomerProfile> {
    const row = await this.uow.withTenant({ tenantId }, (trx) =>
      trx
        .updateTable('customer')
        .set({ display_name: input.display_name })
        .where('id', '=', customerId)
        .returning(['id', 'display_name', 'status', 'created_at'])
        .executeTakeFirst(),
    );
    if (!row) throw new NotFoundError();
    return row as CustomerProfile;
  }

  async listIdentifiers(tenantId: string, customerId: string) {
    return this.uow.withTenant({ tenantId }, (trx) =>
      trx
        .selectFrom('customer_identifier')
        .select(['id', 'kind', 'value', 'verified_at', 'is_primary'])
        .where('customer_id', '=', customerId)
        .orderBy('is_primary', 'desc')
        .orderBy('created_at', 'asc')
        .execute(),
    );
  }
}
