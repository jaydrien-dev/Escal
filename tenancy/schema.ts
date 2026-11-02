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

-- First layer: the application role has no UPDATE or DELETE on audit_log.
CREATE ROLE escal_app NOLOGIN;
GRANT SELECT, INSERT ON tenants TO escal_app;
GRANT SELECT, INSERT, UPDATE ON feature_flags TO escal_app;
GRANT SELECT, INSERT ON audit_log TO escal_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO escal_app;
`;
