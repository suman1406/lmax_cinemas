import { ColumnType, Generated } from 'kysely';

/**
 * Hand-written Kysely schema types. Switch to kysely-codegen once the schema
 * stops changing shape every phase.
 */
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Json = ColumnType<unknown, string | object, string | object>;
/** jsonb that is written as a JSON string and read back as a parsed value. */
type JsonNullable = ColumnType<unknown | null, string | null, string | null>;

// Columns with a database default need `undefined` allowed on INSERT. Wrapping
// ColumnType in Generated<> nests two ColumnTypes and collapses the
// select/insert split, so the defaulted variants are spelled out instead.
type TimestampGenerated = ColumnType<Date, Date | string | undefined, Date | string>;
type JsonGenerated = ColumnType<unknown, string | object | undefined, string | object>;

export interface TenantTable {
  id: Generated<string>;
  name: string;
  status: Generated<string>;
  settings: JsonGenerated;
  created_at: TimestampGenerated;
  updated_at: TimestampGenerated;
}

export interface TenantDomainTable {
  id: Generated<string>;
  tenant_id: string;
  host: string;
  is_primary: Generated<boolean>;
  created_at: TimestampGenerated;
}

export interface LocationTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  address: JsonGenerated;
  timezone: Generated<string>;
  contact: JsonGenerated;
  policies: JsonGenerated;
  status: Generated<string>;
  created_at: TimestampGenerated;
  updated_at: TimestampGenerated;
}

export interface AuditEventTable {
  id: Generated<string>;
  tenant_id: string;
  occurred_at: TimestampGenerated;
  actor_type: string;
  actor_id: string | null;
  location_id: string | null;
  entity_type: string;
  entity_id: string | null;
  action: string;
  before: JsonNullable;
  after: JsonNullable;
  reason: string | null;
  correlation_id: string | null;
  support_session_id: string | null;
  prev_hash: string | null;
  row_hash: string;
}

export interface CustomerTable {
  id: Generated<string>;
  tenant_id: string;
  display_name: string | null;
  status: Generated<string>;
  created_at: TimestampGenerated;
  updated_at: TimestampGenerated;
}

export interface CustomerIdentifierTable {
  id: Generated<string>;
  tenant_id: string;
  customer_id: string;
  kind: 'PHONE' | 'EMAIL';
  value: string;
  verified_at: Timestamp | null;
  is_primary: Generated<boolean>;
  created_at: TimestampGenerated;
}

export interface OtpChallengeTable {
  id: Generated<string>;
  tenant_id: string;
  identifier_value: string;
  kind: 'PHONE' | 'EMAIL';
  purpose: Generated<string>;
  customer_id: string | null;
  code_hash: string;
  expires_at: Timestamp;
  attempts: Generated<number>;
  consumed_at: Timestamp | null;
  created_at: TimestampGenerated;
}

export interface CapabilityTable {
  key: string;
  description: string;
}

export interface RoleTable {
  id: Generated<string>;
  tenant_id: string;
  key: string;
  name: string;
  requires_mfa: Generated<boolean>;
  is_system: Generated<boolean>;
  created_at: TimestampGenerated;
}

export interface RoleCapabilityTable {
  role_id: string;
  capability_key: string;
  tenant_id: string;
}

export interface StaffUserTable {
  id: Generated<string>;
  tenant_id: string;
  kind: 'LMAX' | 'SO';
  email: string;
  name: string;
  status: Generated<string>;
  created_at: TimestampGenerated;
  updated_at: TimestampGenerated;
}

export interface StaffCredentialTable {
  staff_user_id: string;
  tenant_id: string;
  password_hash: string;
  totp_secret_ref: string | null;
  mfa_enrolled_at: Timestamp | null;
  password_changed_at: TimestampGenerated;
  updated_at: TimestampGenerated;
}

export interface StaffRoleTable {
  staff_user_id: string;
  role_id: string;
  tenant_id: string;
  location_ids: Generated<string[]>;
  created_at: TimestampGenerated;
}

export interface StaffInviteTable {
  id: Generated<string>;
  tenant_id: string;
  staff_user_id: string;
  email: string;
  token_hash: string;
  expires_at: Timestamp;
  accepted_at: Timestamp | null;
  invited_by: string | null;
  created_at: TimestampGenerated;
}

export interface SessionTable {
  id: Generated<string>;
  tenant_id: string;
  principal_type: 'CUSTOMER' | 'STAFF' | 'DEVICE';
  principal_id: string;
  audience: string;
  refresh_hash: string;
  device_info: JsonGenerated;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_reason: string | null;
  rotated_to: string | null;
  last_used_at: Timestamp | null;
  created_at: TimestampGenerated;
}

export interface DB {
  tenant: TenantTable;
  tenant_domain: TenantDomainTable;
  location: LocationTable;
  audit_event: AuditEventTable;
  customer: CustomerTable;
  customer_identifier: CustomerIdentifierTable;
  otp_challenge: OtpChallengeTable;
  capability: CapabilityTable;
  role: RoleTable;
  role_capability: RoleCapabilityTable;
  staff_user: StaffUserTable;
  staff_credential: StaffCredentialTable;
  staff_role: StaffRoleTable;
  staff_invite: StaffInviteTable;
  session: SessionTable;
}
