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

-- Organisation (spec 10). The tenants row is the root; this holds its settings.
CREATE TABLE organisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id),
  country text,
  plan text,
  languages jsonb NOT NULL DEFAULT '["en"]',
  settings jsonb NOT NULL DEFAULT '{}',
  approval_rules jsonb NOT NULL DEFAULT '{}',
  dpa_status text NOT NULL DEFAULT 'none'
);

-- Delegation is always time-limited (spec 9.2).
CREATE TABLE delegations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  delegator_id uuid NOT NULL,
  delegate_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, delegator_id) REFERENCES profiles(tenant_id, id),
  FOREIGN KEY (tenant_id, delegate_id) REFERENCES profiles(tenant_id, id),
  CHECK (delegator_id <> delegate_id)
);

CREATE TABLE counterparties (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  type text NOT NULL CHECK (type IN ('supplier', 'client')),
  name text NOT NULL,
  terms jsonb NOT NULL DEFAULT '{}',
  UNIQUE (tenant_id, id)
);

-- Every extracted value keeps a source reference (no orphan values).
CREATE TABLE prices (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  counterparty_id uuid NOT NULL,
  item text NOT NULL,
  value numeric NOT NULL,
  currency text NOT NULL,
  unit text, -- what the value is per: unit, hour, case, ...
  valid_from date,
  valid_to date,
  source_reference text NOT NULL CHECK (source_reference <> ''),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id)
);

CREATE TABLE price_changes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  price_id uuid NOT NULL,
  previous_value numeric NOT NULL,
  new_value numeric NOT NULL,
  detected_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source <> ''),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  FOREIGN KEY (tenant_id, price_id) REFERENCES prices(tenant_id, id)
);

CREATE TABLE order_confirmations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  order_reference text NOT NULL,
  quote_reference text,
  price_used numeric,
  confirmed_price numeric,
  unit text,
  quantity numeric,
  valid_from date,
  valid_to date,
  status text NOT NULL DEFAULT 'extracted' CHECK (status IN ('extracted', 'matched', 'mismatch', 'closed')),
  source text NOT NULL CHECK (source <> '')
);

CREATE TABLE quotes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL,
  items jsonb NOT NULL DEFAULT '[]',
  margin numeric,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'sent', 'rejected')),
  FOREIGN KEY (tenant_id, client_id) REFERENCES counterparties(tenant_id, id)
);

-- file_path starts with the tenant id, so files are tenant-scoped too.
CREATE TABLE source_documents (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  type text NOT NULL CHECK (type IN ('eml', 'pdf', 'xlsx', 'image', 'text')),
  filename text,
  parent_id uuid,
  file_path text NOT NULL,
  extracted_content jsonb,
  content_hash text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, content_hash),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES source_documents(tenant_id, id) ON DELETE SET NULL (parent_id),
  CHECK (file_path LIKE tenant_id::text || '/%')
);

-- Tenant glossary (spec 11.2). Human entries are active at once. An agent entry waits in the
-- review queue (status proposed) and cannot be active without a human reviewer: the CHECK
-- is the second layer behind the service.
CREATE TABLE glossary_entries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  term text NOT NULL CHECK (term <> ''),
  meaning text NOT NULL CHECK (meaning <> ''),
  language text,
  origin text NOT NULL CHECK (origin IN ('human', 'agent')),
  status text NOT NULL CHECK (status IN ('proposed', 'active', 'rejected')),
  proposed_by text NOT NULL,
  reviewed_by uuid,
  source_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (origin = 'human' OR status <> 'active' OR reviewed_by IS NOT NULL),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES profiles(tenant_id, id)
);

-- Every workflow starts in approval mode; see guard_workflow_mode below.
CREATE TABLE workflows (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  active_version_id uuid,
  approval_mode text NOT NULL DEFAULT 'approval' CHECK (approval_mode IN ('approval', 'exception_only')),
  dry_run boolean NOT NULL DEFAULT true, -- spec 7.2: on for every new workflow
  UNIQUE (tenant_id, id)
);

CREATE TABLE workflow_versions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_id uuid NOT NULL,
  version integer NOT NULL,
  definition jsonb NOT NULL,
  created_by text NOT NULL,
  approved_by uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'active', 'retired')),
  UNIQUE (tenant_id, id),
  UNIQUE (workflow_id, version),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows(tenant_id, id)
);

CREATE TABLE runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_version_id uuid NOT NULL,
  trigger jsonb NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'triggered' CHECK (status IN
    ('triggered', 'extracted', 'checked', 'approved', 'rejected', 'escalated', 'acted', 'logged', 'closed')),
  outputs jsonb,
  sandbox boolean NOT NULL DEFAULT false,
  dry_run boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  model_calls integer NOT NULL DEFAULT 0,
  cost numeric NOT NULL DEFAULT 0, -- unit TBD with the cost cap (master.md open decisions)
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id)
);

-- One row per approval item. proposal holds the card fields of spec 9.1; deadline
-- and escalate_to are columns so overdue items can be found.
CREATE TABLE approvals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('change', 'mode_change', 'activation')),
  run_id uuid,
  workflow_id uuid NOT NULL,
  workflow_version_id uuid,
  step text NOT NULL,
  step_type text,
  proposal jsonb NOT NULL,
  payload jsonb,
  deadline timestamptz NOT NULL,
  escalate_to text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'escalated', 'approved', 'rejected')),
  escalated_at timestamptz,
  decided_by uuid,
  decision text CHECK (decision IN ('approved', 'rejected')),
  reason text,
  edited_after jsonb,
  decided_at timestamptz,
  via_delegation uuid,
  applied_at timestamptz,
  created_by text NOT NULL,
  model_version text,
  prompt_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows(tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES runs(tenant_id, id)
);

-- Mode changes need an approved, unapplied request decided by an admin (spec 9.1A).
-- New workflows must start in approval mode.
CREATE FUNCTION guard_workflow_mode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.approval_mode <> 'approval' THEN RAISE EXCEPTION 'workflows start in approval mode'; END IF;
  ELSIF NEW.approval_mode IS DISTINCT FROM OLD.approval_mode THEN
    IF NOT EXISTS (
      SELECT 1 FROM approvals a JOIN memberships m ON m.tenant_id = a.tenant_id AND m.profile_id = a.decided_by
      WHERE a.tenant_id = OLD.tenant_id AND a.workflow_id = OLD.id AND a.kind = 'mode_change'
        AND a.status = 'approved' AND a.applied_at IS NULL
        AND a.payload->>'mode' = NEW.approval_mode AND m.role = 'admin'
    ) THEN RAISE EXCEPTION 'mode change needs an approved request by an admin'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workflows_mode BEFORE INSERT OR UPDATE ON workflows
  FOR EACH ROW EXECUTE FUNCTION guard_workflow_mode();

-- A version goes live only through an approved activation (draft -> active) or as a
-- rollback to a version that was approved before (retired -> active). Versions start as drafts,
-- and a workflow can only point at its own active version. At most one version is active.
CREATE UNIQUE INDEX one_active_version ON workflow_versions (workflow_id) WHERE status = 'active';
CREATE FUNCTION guard_version_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'versions start as drafts'; END IF;
  ELSIF NEW.status = 'active' AND OLD.status <> 'active' THEN
    IF NEW.approved_by IS NULL THEN RAISE EXCEPTION 'a version needs an approver to go active'; END IF;
    IF OLD.status = 'draft' AND NOT EXISTS (
      SELECT 1 FROM approvals a JOIN memberships m ON m.tenant_id = a.tenant_id AND m.profile_id = a.decided_by
      WHERE a.tenant_id = OLD.tenant_id AND a.workflow_id = OLD.workflow_id AND a.kind = 'activation'
        AND a.status = 'approved' AND a.applied_at IS NULL
        AND a.payload->>'version_id' = OLD.id::text AND m.role = 'admin'
    ) THEN RAISE EXCEPTION 'activation needs an approved request by an admin'; END IF;
    IF OLD.status NOT IN ('draft', 'retired') THEN RAISE EXCEPTION 'this version cannot go active'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workflow_versions_status BEFORE INSERT OR UPDATE ON workflow_versions
  FOR EACH ROW EXECUTE FUNCTION guard_version_status();

CREATE FUNCTION guard_active_pointer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active_version_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.active_version_id IS DISTINCT FROM OLD.active_version_id) THEN
    IF NOT EXISTS (
      SELECT 1 FROM workflow_versions v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.active_version_id
        AND v.workflow_id = NEW.id AND v.status = 'active'
    ) THEN RAISE EXCEPTION 'a workflow can only point at its own active version'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workflows_active_pointer BEFORE INSERT OR UPDATE ON workflows
  FOR EACH ROW EXECUTE FUNCTION guard_active_pointer();

-- Auto-approval rules (spec 9.4): the table exists and is OFF. The CHECK means no
-- row can be ON in this build; the app role can only read it.
CREATE TABLE auto_approval_rules (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_id uuid,
  step_type text,
  counterparty_id uuid,
  min_value numeric,
  max_value numeric,
  enabled boolean NOT NULL DEFAULT false CHECK (enabled = false)
);

CREATE TABLE strategy_recommendations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  evidence jsonb NOT NULL,
  recommendation text NOT NULL,
  approval_id uuid,
  node_id uuid, -- the diagram node a go or no-go is about (null for a plain recommendation)
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected'))
);

-- The business diagram (spec 6.4). One status per node; only 'active' nodes run. Evidence and grounding are
-- source references. A change to a node is a draft (draft) until its approval card is approved.
CREATE TABLE strategy_nodes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('department', 'workflow')),
  origin text NOT NULL CHECK (origin IN ('mapped', 'brainstorm', 'intake')),
  label text NOT NULL CHECK (label <> ''),
  status text NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'researched', 'proposed', 'approved', 'active', 'paused')),
  workflow_id uuid,
  evidence jsonb NOT NULL DEFAULT '[]',
  grounding jsonb NOT NULL DEFAULT '[]',
  links jsonb NOT NULL DEFAULT '[]',
  draft jsonb,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows(tenant_id, id)
);

-- The one strategy chat of an organisation. Never updated or deleted, so a return shows the same conversation.
-- A separate conversation (a person can talk to several agents at once). Messages with no thread_id are the main conversation.
-- agent is the agent the conversation is pinned to; null means Jev picks for each message.
CREATE TABLE chat_threads (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL CHECK (title <> ''),
  agent text CHECK (agent IN ('ops', 'sales', 'admin', 'customer_service', 'marketing', 'strategy', 'research', 'builder')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  role text NOT NULL CHECK (role IN ('user', 'agent')),
  author uuid,
  content text NOT NULL CHECK (content <> ''),
  label text CHECK (label IN ('unverified', 'question')),
  node_id uuid,
  thread_id uuid,
  agent text CHECK (agent IN ('ops', 'sales', 'admin', 'customer_service', 'marketing', 'strategy', 'research', 'builder')), -- who handled the message; null while a request is waiting for a person to choose
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Research that runs without the user present. Its summary is posted to the chat when it finishes.
CREATE TABLE research_jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  topic text NOT NULL CHECK (topic <> ''),
  node_id uuid,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  summary text,
  created_by uuid NOT NULL
);

-- What the builder observer noticed (spec 7.6). proposed_fix names a draft version; the live version is never touched.
-- key says which problem this is; evidence lists the record ids behind it, so a scan reports only what is new.
CREATE TABLE observations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_id uuid,
  workflow_version_id uuid,
  issue_type text NOT NULL CHECK (issue_type IN
    ('repeated_failure', 'low_confidence', 'margin_below_threshold', 'approval_overdue', 'connector_problem', 'heavy_editing', 'correction_rate')),
  key text NOT NULL CHECK (key <> ''),
  evidence jsonb NOT NULL DEFAULT '[]',
  explanation text NOT NULL,
  proposed_fix jsonb,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'dismissed'))
);

CREATE TABLE integration_connections (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  provider text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '[]',
  secret_hash text,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked', 'error'))
);

-- Shared memory (spec 11A.5). risk_tier stays null when Jev cannot classify it; a person sets it on approval.
-- 'proposed' = waiting for a person; only 'current' items are used. restricted items (pricing, HR) are
-- seen by admins and the author only; facts from a restricted document inherit it.
CREATE TABLE memory_items (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  type text NOT NULL CHECK (type IN ('document', 'fact', 'observation')),
  entity_key text,
  field text,
  value jsonb,
  unit text,
  currency text,
  valid_from date,
  valid_to date,
  trust_level text NOT NULL CHECK (trust_level IN ('verified', 'employee_provided', 'agent_observed')),
  risk_tier text CHECK (risk_tier IN ('money', 'commitments', 'identity', 'general')),
  source_reference text NOT NULL CHECK (source_reference <> ''),
  author text NOT NULL,
  status text NOT NULL DEFAULT 'current' CHECK (status IN ('proposed', 'current', 'superseded', 'rejected', 'conflict')),
  supersedes_id uuid,
  document_id uuid,
  restricted boolean NOT NULL DEFAULT false,
  auto_accepted boolean NOT NULL DEFAULT false,
  approved_by uuid,
  training_eligible text NOT NULL DEFAULT 'unknown' CHECK (training_eligible IN ('yes', 'no', 'unknown')),
  consent_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id) REFERENCES memory_items(tenant_id, id) ON DELETE SET NULL (supersedes_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents(tenant_id, id)
);

CREATE TABLE correction_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  memory_item_id uuid NOT NULL,
  old_value jsonb,
  new_value jsonb,
  reason_code text NOT NULL CHECK (reason_code IN ('wrong_value', 'wrong_source', 'outdated', 'wrong_entity', 'other')),
  note text,
  actor uuid NOT NULL,
  affected_outputs jsonb NOT NULL DEFAULT '[]',
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, memory_item_id) REFERENCES memory_items(tenant_id, id)
);

-- Which memory items an output used (spec 11A.4). No foreign key on item_id: deleting an item must not
-- erase the record that an output used it. trust_level is the label at the time of use.
CREATE TABLE memory_usage (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  item_id uuid NOT NULL,
  output_type text NOT NULL CHECK (output_type <> ''),
  output_id text NOT NULL CHECK (output_id <> ''),
  trust_level text NOT NULL,
  output_sent boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now()
);

-- Memory items that need a person (spec 11A.3, 11A.4): approval, conflict, affected by correction.
-- Session 11 shows these in the Inbox. No foreign keys to items, so deleting a document cannot be blocked.
CREATE TABLE inbox_items (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('memory_approval', 'conflict', 'affected_by_correction')),
  memory_item_id uuid NOT NULL,
  other_item_id uuid,
  detail jsonb NOT NULL,
  suggested_action text CHECK (suggested_action IN ('requote', 'resend', 'no_action')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every Jev call that got an answer (spec 5.1, D8). human_label is a placeholder a person fills in
-- later, for calibration (Session 10); it is the only column that can change.
CREATE TABLE jev_predictions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('routing', 'risk_tier', 'confidence')),
  question text NOT NULL,
  state jsonb NOT NULL,
  label text NOT NULL,
  confidence double precision NOT NULL,
  answer jsonb NOT NULL,
  model text NOT NULL,
  sdk_version text NOT NULL,
  human_label text,
  at timestamptz NOT NULL DEFAULT now()
);

-- What a departmental agent produced (spec 6). Always a draft: nothing here is sent. Never updated or deleted.
-- Versions are what the output was made with ('none' when no model or prompt was involved).
CREATE TABLE agent_outputs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  agent text NOT NULL CHECK (agent IN ('ops', 'sales', 'admin', 'customer_service', 'marketing', 'strategy', 'research', 'builder')),
  kind text NOT NULL CHECK (kind <> ''),
  content jsonb NOT NULL,
  model_version text NOT NULL,
  prompt_version text NOT NULL,
  workflow_id uuid NOT NULL,
  workflow_version_id uuid,
  approval_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows(tenant_id, id)
);

-- Schema only until Stage C (spec 11A.6, D27). The app role gets no grants on these.
CREATE TABLE dataset_snapshots (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  item_ids jsonb NOT NULL,
  built_at timestamptz NOT NULL,
  approvals_relied_on jsonb NOT NULL DEFAULT '[]'
);

CREATE TABLE model_registry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  base_model text NOT NULL,
  base_model_licence text NOT NULL,
  snapshot_ids jsonb NOT NULL DEFAULT '[]',
  evaluation_result_ids jsonb NOT NULL DEFAULT '[]',
  approver uuid,
  status text NOT NULL CHECK (status IN ('training', 'evaluating', 'serving', 'retired'))
);

-- First layer: the application role has no UPDATE or DELETE on audit_log.
CREATE ROLE escal_app NOLOGIN;
GRANT SELECT, INSERT ON tenants TO escal_app;
GRANT SELECT, INSERT, UPDATE ON feature_flags TO escal_app;
GRANT SELECT, INSERT ON audit_log TO escal_app;
GRANT SELECT, INSERT, UPDATE ON profiles, memberships, invitations, sessions, role_offers TO escal_app;
GRANT SELECT, INSERT ON assignments TO escal_app;
GRANT SELECT, INSERT, UPDATE ON organisations, workflows TO escal_app;
GRANT SELECT, INSERT, UPDATE ON counterparties, prices, price_changes, order_confirmations, quotes TO escal_app;
GRANT SELECT, INSERT ON source_documents, glossary_entries, delegations, runs, workflow_versions, strategy_recommendations,
  observations, integration_connections, correction_events, approvals, memory_items TO escal_app;
GRANT UPDATE (status, approved_by) ON workflow_versions TO escal_app;
GRANT UPDATE (status, steps, outputs, model_calls, cost) ON runs TO escal_app;
GRANT UPDATE (extracted_content) ON source_documents TO escal_app;
GRANT UPDATE (status, reviewed_by) ON glossary_entries TO escal_app;
GRANT UPDATE (status) ON strategy_recommendations, observations, integration_connections TO escal_app;
GRANT SELECT, INSERT ON chat_messages, chat_threads TO escal_app;
GRANT SELECT, INSERT, UPDATE ON strategy_nodes, research_jobs TO escal_app;
GRANT UPDATE (status, approved_by, trust_level, risk_tier) ON memory_items TO escal_app;
GRANT UPDATE (affected_outputs) ON correction_events TO escal_app;
GRANT SELECT, INSERT ON memory_usage, inbox_items, agent_outputs TO escal_app;
GRANT UPDATE (output_sent) ON memory_usage TO escal_app;
GRANT UPDATE (status, resolution, decided_by, decided_at) ON inbox_items TO escal_app;
-- Deleting a document removes its facts (spec 11A.4); nothing else in memory can be deleted.
GRANT DELETE ON memory_items, correction_events, source_documents TO escal_app;
GRANT UPDATE (revoked_at) ON delegations TO escal_app;
GRANT SELECT, INSERT ON jev_predictions TO escal_app;
GRANT UPDATE (human_label) ON jev_predictions TO escal_app;
GRANT UPDATE (status, escalated_at, decided_by, decision, reason, edited_after, decided_at, via_delegation, applied_at) ON approvals TO escal_app;
GRANT SELECT ON auto_approval_rules TO escal_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO escal_app;
`;
