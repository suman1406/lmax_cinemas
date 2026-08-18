-- 0004: the platform capability vocabulary, plus tenant role provisioning.
--
-- Capability keys are taken directly from the Capability column of the backend
-- specification §2 endpoint tables. Personas are separated by capability, not
-- by route prefix (spec §1.2), so this list is the authoritative permission
-- vocabulary for the whole API.
INSERT INTO capability (key, description) VALUES
  ('counter.book',            'Sell tickets at the counter'),
  ('counter.reprint',         'Reprint a counter ticket (audited, never a second sale)'),
  ('counter.shift.read',      'View own shift summary and report'),
  ('scan.validate',           'Validate tickets at the gate'),
  ('scan.conflict.resolve',   'Resolve cross-device offline scan conflicts'),
  ('show.manage',             'Create, update and publish shows'),
  ('show.reopen',             'Reopen a closed show'),
  ('show.cancel',             'Cancel or reschedule a show'),
  ('seat.block',              'Block and unblock seats'),
  ('booking.read',            'Search and view bookings for support'),
  ('booking.refund.initiate', 'Initiate a refund for an exception case'),
  ('catalog.manage',          'Manage movies, screens, seat maps and seat classes'),
  ('location.manage',         'Manage locations, contact details and policies'),
  ('price.manage',            'Set ticket prices and view price versions'),
  ('promotion.manage',        'Create and manage promotions'),
  ('policy.manage',           'View and set the customer cancellation policy'),
  ('staff.read',              'View staff assigned to accessible locations'),
  ('staff.manage',            'Invite, activate, suspend, revoke and re-scope staff'),
  ('device.read',             'View scanner devices (read-only)'),
  ('device.manage',           'Register, assign, suspend and revoke scanner devices'),
  ('report.read',             'View operational reports'),
  ('report.export',           'Queue and download exports'),
  ('report.platform',         'View full platform and cross-tenant reports'),
  ('finance.read',            'Read authorised sales, refund and settlement reports'),
  ('invoice.read',            'View invoices and invoice detail'),
  ('invoice.create',          'Preview and generate invoices'),
  ('invoice.issue',           'Issue, send, resend and cancel invoices'),
  ('invoice.adjust',          'Issue credit and debit notes'),
  ('billing.close',           'Close a billing period'),
  ('exception.read',          'View reconciliation exceptions'),
  ('exception.manage',        'Resolve reconciliation exceptions'),
  ('settlement.read',         'View settlement records'),
  ('settlement.manage',       'Configure settlement mode and bearers'),
  ('provider.manage',         'Register and configure payment providers'),
  ('rule.manage',             'Draft, edit and simulate commercial rule sets'),
  ('rule.approve',            'Approve, schedule, activate and deactivate rule sets'),
  ('visibility.manage',       'Configure financial field visibility policies'),
  ('tenant.manage',           'Create and configure tenants, locations and domains'),
  ('plan.manage',             'Manage commercial plans'),
  ('role.manage',             'Manage staff permission templates'),
  ('so.user.manage',          'Invite and revoke Second Origin users'),
  ('support.read',            'Read tenant data during an active support session'),
  ('support.diagnose',        'Run non-mutating diagnostics during support'),
  ('support.grant',           'Grant and revoke time-limited support sessions'),
  ('platform.manage',         'Manage feature flags, app config and maintenance mode'),
  ('audit.read',              'Query the immutable audit log')
ON CONFLICT (key) DO NOTHING;

-- Default role templates for a tenant.
--
-- Roles are tenant-scoped rows, so every tenant needs its own set. This
-- function is the single place that creates them: called by the dev seed now,
-- and by super-admin tenant provisioning (POST /tenants) later. It is
-- idempotent, so re-running it is safe.
--
-- MFA requirements follow spec §2.2's proposal (LMAX admin and theater
-- manager). That proposal is explicitly marked "confirmation required", which
-- is why it is data in a column rather than a hardcoded rule.
CREATE OR REPLACE FUNCTION provision_tenant_roles(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r            record;
  v_role_id    uuid;
  role_defs    jsonb := '[
    {"key": "COUNTER_STAFF",   "name": "Counter staff",        "mfa": false,
     "caps": ["counter.book", "counter.shift.read"]},
    {"key": "GATE_VALIDATOR",  "name": "Gate validator",       "mfa": false,
     "caps": ["scan.validate"]},
    {"key": "THEATER_MANAGER", "name": "Theater manager",      "mfa": true,
     "caps": ["show.manage", "show.reopen", "show.cancel", "seat.block",
              "booking.read", "booking.refund.initiate", "scan.validate",
              "scan.conflict.resolve", "counter.reprint", "staff.read",
              "report.read"]},
    {"key": "LMAX_ADMIN",      "name": "LMAX admin",           "mfa": true,
     "caps": ["catalog.manage", "location.manage", "price.manage",
              "promotion.manage", "policy.manage", "staff.read",
              "staff.manage", "device.read", "exception.read",
              "booking.read", "report.read", "report.export"]},
    {"key": "LMAX_FINANCE",    "name": "LMAX finance/reviewer", "mfa": false,
     "caps": ["finance.read", "invoice.read", "report.read", "report.export"]}
  ]'::jsonb;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(role_defs) AS d(def)
  LOOP
    INSERT INTO role (tenant_id, key, name, requires_mfa, is_system)
    VALUES (p_tenant_id,
            r.def ->> 'key',
            r.def ->> 'name',
            (r.def ->> 'mfa')::boolean,
            true)
    ON CONFLICT (tenant_id, key) DO UPDATE SET name = EXCLUDED.name
    RETURNING id INTO v_role_id;

    INSERT INTO role_capability (role_id, capability_key, tenant_id)
    SELECT v_role_id, cap, p_tenant_id
    FROM jsonb_array_elements_text(r.def -> 'caps') AS c(cap)
    ON CONFLICT (role_id, capability_key) DO NOTHING;
  END LOOP;
END $$;
