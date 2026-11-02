// The only place DDL lives. Raw SQL is allowed in tenancy/ and nowhere else.
export const SCHEMA = `
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE feature_flags (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  flag text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, flag)
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor text NOT NULL,
  action text NOT NULL,
  entity text NOT NULL,
  before jsonb,
  after jsonb,
  source text,
  model_version text,
  prompt_version text,
  workflow_version text,
  at timestamptz NOT NULL DEFAULT now()
);

-- Second layer: even the table owner cannot change or remove audit rows.
CREATE FUNCTION audit_log_reject() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_reject();
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_reject();


-- Accounts (spec 9A). One organisation per profile: profiles.email is unique.
CREATE TABLE profiles (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  phone text,
  language text NOT NULL DEFAULT 'en',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  password_hash text NOT NULL,
  mfa_secret text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  notice_version text NOT NULL,
  consented_at timestamptz NOT NULL,
  UNIQUE (tenant_id, id)
);

CREATE TABLE memberships (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('admin', 'employee')),
  PRIMARY KEY (tenant_id, profile_id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES profiles(tenant_id, id)
);

CREATE TABLE invitations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'employee')),
  token_hash text NOT NULL UNIQUE,
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL,
  mfa_verified boolean NOT NULL DEFAULT false,
  last_seen timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false
);

CREATE TABLE assignments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('workflow', 'step_type')),
  ref text NOT NULL,
  UNIQUE (tenant_id, profile_id, kind, ref)
);

CREATE TABLE role_offers (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL,
  role text NOT NULL CHECK (role = 'admin'),
  offered_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz
);

-- Last-admin rule, second layer (the service layer checks first). The advisory
-- lock serialises concurrent changes within one organisation.
CREATE FUNCTION guard_last_admin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid; tid uuid; leaving boolean;
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    pid := OLD.profile_id; tid := OLD.tenant_id;
    leaving := OLD.role = 'admin' AND (TG_OP = 'DELETE' OR NEW.role <> 'admin');
  ELSE
    pid := OLD.id; tid := OLD.tenant_id;
    leaving := OLD.status = 'active' AND (TG_OP = 'DELETE' OR NEW.status <> 'active')
      AND EXISTS (SELECT 1 FROM memberships WHERE tenant_id = tid AND profile_id = pid AND role = 'admin');
  END IF;
  IF leaving THEN
    PERFORM pg_advisory_xact_lock(hashtext(tid::text));
    IF EXISTS (SELECT 1 FROM profiles WHERE id = pid AND status = 'active')
       AND NOT EXISTS (SELECT 1 FROM memberships m JOIN profiles p ON p.id = m.profile_id
                       WHERE m.tenant_id = tid AND m.role = 'admin' AND p.status = 'active' AND p.id <> pid) THEN
      RAISE EXCEPTION 'last active admin';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_last_admin BEFORE UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION guard_last_admin();
CREATE TRIGGER profiles_last_admin BEFORE UPDATE OR DELETE ON profiles
  FOR EACH ROW EXECUTE FUNCTION guard_last_admin();

-- First layer: the application role has no UPDATE or DELETE on audit_log.
CREATE ROLE escal_app NOLOGIN;
GRANT SELECT, INSERT ON tenants TO escal_app;
GRANT SELECT, INSERT, UPDATE ON feature_flags TO escal_app;
GRANT SELECT, INSERT ON audit_log TO escal_app;
GRANT SELECT, INSERT, UPDATE ON profiles, memberships, invitations, sessions, role_offers TO escal_app;
GRANT SELECT, INSERT ON assignments TO escal_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO escal_app;
`;
