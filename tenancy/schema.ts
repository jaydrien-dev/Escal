// The only place DDL lives. Raw SQL is allowed in tenancy/ and nowhere else.
export const SCHEMA = `
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  join_code text UNIQUE, -- the 8-character code people use to ask to join (17 Nov 2026); null until the organisation is set up
  personal boolean NOT NULL DEFAULT false -- true for a person's own space before they create or join an organisation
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
  contact_email text, -- Session 21: for a profile linked from another business, the person's real address (email is a placeholder there)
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

-- A person asks to join an organisation by its code (17 Nov 2026). tenant_id is the organisation asked; the person's own space is from_tenant_id. An admin decides.
CREATE TABLE join_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL,
  from_tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  email text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid
);
CREATE UNIQUE INDEX join_requests_one_open ON join_requests (profile_id) WHERE status = 'pending';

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
  email text, -- the address mail from this client comes from (lower case); mail from it opens or joins this client's chat
  stage text, -- where a client is now, one of the organisation's stage names (null: the first). Changes are audited.
  UNIQUE (tenant_id, id)
);

-- A small job inside one client session (founder, 8 Nov 2026). Not a workflow: a tracked item with a title and a state.
CREATE TABLE session_jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  thread_id uuid NOT NULL,
  title text NOT NULL CHECK (title <> ''),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_by uuid,
  done_at timestamptz
);

-- Session 13H. A job is one request from the day it arrives to the day it is closed; a client has a series of them. Stage names are the
-- organisation's own list (placeholders until the founder names them). History is read from the audit log, not stored twice.
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  counterparty_id uuid NOT NULL,
  reference text NOT NULL CHECK (reference <> ''),
  title text NOT NULL DEFAULT '',
  stage text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id)
);
CREATE UNIQUE INDEX one_open_job_per_client ON jobs (tenant_id, counterparty_id) WHERE status = 'open';
-- Links, not copies: what a job points at, each with the source that justifies the link. No orphan values.
CREATE TABLE job_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  job_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('enquiry', 'document', 'quote', 'approval', 'order_check', 'run', 'task')),
  ref uuid NOT NULL,
  source text NOT NULL CHECK (source <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, job_id, kind, ref),
  FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)
);

CREATE TABLE client_payments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  counterparty_id uuid NOT NULL,
  amount numeric,
  currency text,
  note text,
  -- received: marked by a person and counted. awaiting_check: marked, and an admin has to confirm it first (a setting). confirmed: an admin
  -- confirmed it. not_received: a person marked that it has not come, or an admin did not confirm it.
  status text NOT NULL CHECK (status IN ('received', 'awaiting_check', 'confirmed', 'not_received')),
  marked_by uuid NOT NULL,
  marked_at timestamptz NOT NULL DEFAULT now(),
  checked_by uuid,
  checked_at timestamptz,
  FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id)
);
CREATE UNIQUE INDEX one_client_per_email ON counterparties (tenant_id, lower(email)) WHERE email IS NOT NULL;

-- Which employees may see a client's chat and record. Admins see every client. Nothing is deleted: access ends with revoked_at.
CREATE TABLE client_access (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  counterparty_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  granted_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id),
  FOREIGN KEY (tenant_id, profile_id) REFERENCES profiles(tenant_id, id)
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
  confirmed_at timestamptz NOT NULL DEFAULT now(), -- when the price was last known to be right; a price older than PRICE_STALE_DAYS is flagged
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
  type text NOT NULL CHECK (type IN ('eml', 'pdf', 'xlsx', 'image', 'text', 'opaque')),
  filename text,
  parent_id uuid,
  file_path text NOT NULL,
  extracted_content jsonb,
  -- stored: the original is safe, nothing read yet. extracted / failed: a reader ran. unreadable: kept, but no reader for it yet.
  processing text NOT NULL DEFAULT 'stored' CHECK (processing IN ('stored', 'extracted', 'failed', 'unreadable', 'duplicate')),
  -- Same words as an earlier document in other bytes (a re-forward). Linked and kept, never dropped.
  text_hash text,
  duplicate_of uuid,
  content_hash text NOT NULL,
  transcript text, -- a picture or PDF copied into text by the vision model (extraction/extract.ts); null for anything that has text of its own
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
  workflow_id uuid, -- the workflow engine was removed (17 Nov 2026): null for every new card; old rows keep theirs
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
  agent text CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting')),
  client_id uuid, -- a conversation about one client; null for the other chats
  workflow_id uuid, -- the workflow a Builder chat is building, set by its first message
  created_by uuid NOT NULL,
  deleted_at timestamptz, -- a deleted session is hidden, never erased (the audit log keeps who and when)
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chat_messages (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  role text NOT NULL CHECK (role IN ('user', 'agent')),
  author uuid,
  content text NOT NULL CHECK (content <> ''),
  label text CHECK (label IN ('unverified', 'question', 'complete', 'summary', 'state')),
  node_id uuid,
  thread_id uuid,
  approval_id uuid, -- a preview waiting for Do it (a quote for the client of this chat)
  agent text CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting')), -- who handled the message; null while a request is waiting for a person to choose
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

-- A helper's own piece of work: its own context, tools and budget (founder, 7 Nov 2026). Helpers can run side by side.
CREATE TABLE agent_tasks (
  thread_id uuid, -- the chat the result is posted to, if the job was started from one
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  agent text NOT NULL,
  goal text NOT NULL CHECK (goal <> ''),
  parent_id uuid, -- the task that handed this one over
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'stopped')),
  context text, -- the only thing the parent handed over; nothing else is shared between agents
  transcript jsonb NOT NULL DEFAULT '[]', -- this agent's own messages and tool calls
  result jsonb, -- { summary, evidence } once done; the summary is the model's words, the rest is recorded by the platform
  turns integer NOT NULL DEFAULT 0,
  model_calls integer NOT NULL DEFAULT 0,
  tools_used jsonb NOT NULL DEFAULT '{}',
  plan jsonb NOT NULL DEFAULT '[]', -- the steps the helper set itself, and what each came to (Loop Engineering rule 1): recorded as the job goes
  node_id uuid,
  priority smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3), -- 1 first, 2 normal, 3 later: the order a helper takes its waiting jobs in
  worker integer, -- which of the helper's numbered workers (Research 1, 2, 3) took it; set when it is picked up
  attempts integer NOT NULL DEFAULT 0, -- how many times a failure of the server or the model has already put it back in the list (session 26)
  not_before timestamptz, -- a retry waits until this time
  heartbeat_at timestamptz, -- a running job writes this every 30 seconds, from whichever process runs it
  started_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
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

-- Mailbox connections (Session 13A). Secrets are sealed with CREDENTIAL_KEY and bound to the tenant; revoking sets ciphertext to NULL.
CREATE TABLE connection_secrets (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  ciphertext text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, connection_id)
);
CREATE TABLE mailboxes (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  auth text NOT NULL CHECK (auth IN ('password', 'google', 'microsoft')),
  host text NOT NULL,
  port integer NOT NULL DEFAULT 993,
  username text NOT NULL,
  folders jsonb NOT NULL DEFAULT '[]',
  cursors jsonb NOT NULL DEFAULT '{}',
  last_pull_at timestamptz,
  last_error text,
  sent_folders jsonb NOT NULL DEFAULT '[]', -- folders (among those read) that hold what people sent: shadow mode compares against these
  PRIMARY KEY (tenant_id, connection_id)
);
-- One row per message read: where it came from (provider, folder, message id) and the document it became.
CREATE TABLE mail_messages (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  provider text NOT NULL,
  folder text NOT NULL,
  uid bigint NOT NULL,
  message_id text NOT NULL,
  document_id uuid NOT NULL,
  -- Read from the headers: used by the evidence digest and shadow mode (Session 13C).
  sender text,
  thread_key text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, connection_id, message_id)
);
-- Sign-in handshakes: only a hash of the state is kept; it works once, for the admin who started it.
CREATE TABLE oauth_states (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  state_hash text NOT NULL,
  profile_id uuid NOT NULL,
  provider text NOT NULL,
  username text NOT NULL,
  verifier text NOT NULL,
  purpose text NOT NULL DEFAULT 'mail', -- 'mail', 'workplace' (read only) or 'workplace_write' (Session 13B): a state made for one use cannot finish another
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz,
  PRIMARY KEY (tenant_id, state_hash)
);

-- Workplace files and calendar (Session 13B). One row per connected account; what the admin picked; one cursor per picked item.
CREATE TABLE workplace_accounts (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  auth text NOT NULL,                       -- which adapter reads it: 'google' or 'microsoft'
  username text NOT NULL,
  files jsonb NOT NULL DEFAULT '[]',        -- picked files and folders: [{ id, name, kind }]
  calendars jsonb NOT NULL DEFAULT '[]',    -- picked calendars: [{ id, name }]
  cursors jsonb NOT NULL DEFAULT '{}',      -- picked id -> ISO time of the last complete read
  last_sync_at timestamptz,
  last_error text,
  PRIMARY KEY (tenant_id, connection_id)
);
-- Every version of every file read. A changed file adds a row and a document; the old ones are kept (nothing is updated or deleted).
CREATE TABLE workplace_files (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  provider text NOT NULL,
  file_id text NOT NULL,
  revision text NOT NULL,
  name text NOT NULL,
  document_id uuid NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, connection_id, file_id, revision)
);
-- Which version of each calendar event was last put into memory (the event is the source).
CREATE TABLE workplace_events (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  event_id text NOT NULL,
  version text NOT NULL,
  memory_item_id uuid,
  PRIMARY KEY (tenant_id, connection_id, event_id)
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
  -- withheld = a privacy rule keeps it out of memory: it is never listed, searched or used, and nothing says it exists.
  status text NOT NULL DEFAULT 'current' CHECK (status IN ('proposed', 'current', 'superseded', 'rejected', 'conflict', 'retired', 'withheld')),
  -- retired = archived: kept with its original, not used, restorable by an admin. Nothing in memory is ever deleted.
  retired_reason text,
  supersedes_id uuid,
  document_id uuid,
  restricted boolean NOT NULL DEFAULT false,
  thread_id uuid, -- a note for one client session only (null: business memory). Only that session's helpers read it.
  auto_accepted boolean NOT NULL DEFAULT false,
  approved_by uuid,
  training_eligible text NOT NULL DEFAULT 'unknown' CHECK (training_eligible IN ('yes', 'no', 'unknown')),
  consent_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id) REFERENCES memory_items(tenant_id, id) ON DELETE SET NULL (supersedes_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents(tenant_id, id)
);

-- The organisation's own privacy rules (the second layer). The first layer lives in code (memory/privacy.ts). A rule is switched off, never deleted.
CREATE TABLE privacy_rules (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  rule text NOT NULL CHECK (rule <> ''),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Session 13D: a step done by a person. The run waits on it. A task has a role as owner (admin or employee), never a name.
CREATE TABLE workflow_tasks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  run_id uuid NOT NULL,
  step_id text NOT NULL,
  label text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('assisted', 'manual')),
  owner text NOT NULL CHECK (owner IN ('admin', 'employee')),
  due_at timestamptz NOT NULL,
  evidence_kinds jsonb NOT NULL,
  prepared text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped')),
  evidence_ref text,
  candidate_ref text,
  override_reason text,
  closed_by text,
  closed_at timestamptz,
  reminded_owner_at timestamptz,
  reminded_admin_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, run_id, step_id)
);

-- Session 13E: the public sites the platform may read (no logins, ever). needs_person = the site asked for a sign-in.
CREATE TABLE web_sites (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  host text NOT NULL CHECK (host <> ''),
  active boolean NOT NULL DEFAULT true,
  needs_person boolean NOT NULL DEFAULT false,
  added_by uuid NOT NULL,
  last_read_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, host)
);

-- Session 13F: a one-tap link. One person, one routine action, once. Only a hash of the secret is kept.
CREATE TABLE digest_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  token_hash text NOT NULL,
  profile_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('approve_routine', 'approve_safe', 'task_candidate')),
  target_id uuid,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, token_hash)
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
-- Session 11 shows these in the Inbox. tidy_up = an old, expired or copied item an admin may archive. No foreign keys to items.
CREATE TABLE inbox_items (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('memory_approval', 'conflict', 'affected_by_correction', 'tidy_up', 'step_question', 'shadow_difference', 'done_by_hand', 'job_question')),
  memory_item_id uuid, -- null for the Session 13C cards, which point at ref_id instead
  ref_id uuid,
  other_item_id uuid,
  detail jsonb NOT NULL,
  suggested_action text CHECK (suggested_action IN ('requote', 'resend', 'no_action')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Session 13C. Evidence-first drafting: what each drafted step rests on, and the one-tap answer (yes, change, not_sure).
-- Only a yes confirms a step; anything else leaves it Unconfirmed.
CREATE TABLE step_reviews (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_version_id uuid NOT NULL,
  step_id text NOT NULL,
  evidence text,
  sources jsonb NOT NULL DEFAULT '[]',
  answer text CHECK (answer IN ('yes', 'change', 'not_sure')),
  answered_at timestamptz,
  UNIQUE (tenant_id, workflow_version_id, step_id),
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id)
);

-- Shadow mode: what a version would have done on a real trigger, and later what a person did. No column here names a person
-- or a mailbox: nothing may be broken down by employee.
CREATE TABLE shadow_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  workflow_version_id uuid NOT NULL,
  run_id uuid NOT NULL,
  thread_key text NOT NULL,
  proposal jsonb NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'same', 'different', 'undecided', 'none_seen')),
  human_ref text,
  resolution text CHECK (resolution IN ('mine', 'theirs', 'both', 'same')),
  created_at timestamptz NOT NULL DEFAULT now(),
  compared_at timestamptz,
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES runs(tenant_id, id)
);

-- An outcome seen with no workflow run behind it. Counted, never attributed to a person.
CREATE TABLE done_by_hand (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  source_ref text NOT NULL,
  thread_key text,
  normal text CHECK (normal IN ('yes', 'no')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_ref)
);

-- Every Jev call that got an answer (spec 5.1, D8). human_label is a placeholder a person fills in
-- later, for calibration (Session 10); it is the only column that can change.
CREATE TABLE jev_predictions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('routing', 'risk_tier', 'confidence', 'classification')),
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
  agent text NOT NULL CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting')),
  kind text NOT NULL CHECK (kind <> ''),
  content jsonb NOT NULL,
  model_version text NOT NULL,
  prompt_version text NOT NULL,
  workflow_id uuid, -- null since the workflow engine was removed (17 Nov 2026)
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
GRANT UPDATE (name, join_code, personal) ON tenants TO escal_app;
GRANT SELECT, INSERT ON join_requests TO escal_app;
GRANT UPDATE (status, decided_at, decided_by) ON join_requests TO escal_app;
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
GRANT UPDATE (extracted_content, processing, transcript) ON source_documents TO escal_app;
GRANT UPDATE (status, reviewed_by) ON glossary_entries TO escal_app;
GRANT UPDATE (status) ON strategy_recommendations, observations, integration_connections TO escal_app;
GRANT SELECT, INSERT ON connection_secrets, mailboxes, mail_messages, oauth_states TO escal_app;
GRANT UPDATE (ciphertext, updated_at) ON connection_secrets TO escal_app;
GRANT UPDATE (folders, cursors, last_pull_at, last_error, sent_folders) ON mailboxes TO escal_app;
GRANT SELECT, INSERT ON web_sites TO escal_app;
GRANT UPDATE (active, needs_person, last_read_at, last_error) ON web_sites TO escal_app;
GRANT SELECT, INSERT ON digest_links TO escal_app;
GRANT UPDATE (used_at) ON digest_links TO escal_app;
GRANT SELECT, INSERT ON workflow_tasks TO escal_app;
GRANT UPDATE (status, evidence_ref, candidate_ref, override_reason, closed_by, closed_at, reminded_owner_at, reminded_admin_at) ON workflow_tasks TO escal_app;
GRANT SELECT, INSERT ON step_reviews, shadow_runs, done_by_hand TO escal_app;
GRANT UPDATE (answer, answered_at) ON step_reviews TO escal_app;
GRANT UPDATE (status, human_ref, resolution, compared_at) ON shadow_runs TO escal_app;
GRANT UPDATE (normal) ON done_by_hand TO escal_app;
GRANT UPDATE (used_at) ON oauth_states TO escal_app;
GRANT SELECT, INSERT ON workplace_accounts, workplace_files, workplace_events TO escal_app;
GRANT UPDATE (files, calendars, cursors, last_sync_at, last_error) ON workplace_accounts TO escal_app;
GRANT UPDATE (version, memory_item_id) ON workplace_events TO escal_app;
-- Compacting a chat (founder, 10 Nov 2026): the older messages are folded into a summary the helpers read instead. Messages are never deleted.
CREATE TABLE chat_summaries (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  thread_id uuid NOT NULL,
  upto_seq bigint NOT NULL, -- the summary stands for every message up to and including this one
  content text NOT NULL CHECK (content <> ''),
  tokens_before integer NOT NULL DEFAULT 0,
  tokens_after integer NOT NULL DEFAULT 0,
  auto boolean NOT NULL DEFAULT false,
  calls integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, thread_id, upto_seq)
);
-- Action items taken from a meeting transcript (founder, 11 Nov 2026). Each cites the transcript lines it came from; an owner is set only when the
-- name said in the meeting matches exactly one person, otherwise a person assigns it.
CREATE TABLE meeting_actions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  thread_id uuid,
  document_id uuid NOT NULL,
  task text NOT NULL CHECK (task <> ''),
  owner_said text,
  owner_profile_id uuid,
  due_said text,
  due_on date,
  source_lines text NOT NULL CHECK (source_lines <> ''),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  done_by uuid
);
GRANT SELECT, INSERT ON meeting_actions TO escal_app;
GRANT UPDATE (owner_profile_id, due_on, status, done_at, done_by) ON meeting_actions TO escal_app;
-- Alerts the helpers' recurring checks put in the Inbox (founder, 12 Nov 2026). One row per thing found; a person marks it done or snoozes it.
CREATE TABLE loop_alerts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  loop text NOT NULL,
  agent text NOT NULL,
  key text NOT NULL,
  summary text NOT NULL CHECK (summary <> ''),
  reason text NOT NULL CHECK (reason <> ''),
  source text NOT NULL CHECK (source <> ''),
  link text,
  draft text,
  lane text NOT NULL DEFAULT 'work' CHECK (lane IN ('decide', 'work', 'notes')),
  urgent boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  snooze_until timestamptz,
  raised_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  bumped_at timestamptz, -- the last time the same finding came up again: the one alert is brought to the top, not a second one made (17 Nov 2026)
  times integer NOT NULL DEFAULT 1
);
GRANT SELECT, INSERT ON loop_alerts TO escal_app;
GRANT UPDATE (status, snooze_until, resolved_at, resolved_by, summary, reason, link, draft, urgent, bumped_at, times) ON loop_alerts TO escal_app;
CREATE INDEX loop_alerts_by_loop ON loop_alerts (tenant_id, loop, key);
-- What the helpers make (founder, 16 Nov 2026): a diagram or a document, kept as its source (Mermaid or Markdown) and as files in the formats asked for. Nothing is changed or deleted.
CREATE TABLE artifacts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('diagram', 'document')),
  title text NOT NULL CHECK (title <> ''),
  summary text,
  source_lang text NOT NULL CHECK (source_lang IN ('mermaid', 'markdown')),
  source text NOT NULL,
  files jsonb NOT NULL DEFAULT '[]',
  note text,
  made_by text NOT NULL CHECK (made_by <> ''),
  thread_id uuid,
  task_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON artifacts TO escal_app;
CREATE INDEX artifacts_by_tenant ON artifacts (tenant_id, created_at);
-- The plan and state of every pass of a recurring check (Loop Engineering rules 1 to 4): the steps, what was found, what was handed over, why it stopped.
CREATE TABLE loop_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  loop text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'reset')),
  steps jsonb NOT NULL DEFAULT '[]',
  found integer NOT NULL DEFAULT 0,
  raised integer NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
GRANT SELECT, INSERT ON loop_runs TO escal_app;
GRANT UPDATE (status, steps, found, raised, error, ended_at) ON loop_runs TO escal_app;
CREATE INDEX loop_runs_by_loop ON loop_runs (tenant_id, loop, seq);
-- What we order from a supplier to fill a client's order (founder, 13 Nov 2026): proposed from the approved quote, approved and sent like any message, then marked paid by the team.
CREATE TABLE supplier_orders (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  items jsonb NOT NULL DEFAULT '[]',
  total numeric NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'sent', 'paid', 'cancelled')),
  approval_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  paid_at timestamptz,
  paid_by uuid
);
GRANT SELECT, INSERT ON supplier_orders TO escal_app;
GRANT UPDATE (status, approval_id, approved_at, paid_at, paid_by) ON supplier_orders TO escal_app;
CREATE INDEX supplier_orders_by_quote ON supplier_orders (tenant_id, quote_id, supplier_id);
-- Goals an admin sets (founder, 13 Nov 2026): measured from records, never by a model.
CREATE TABLE goals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('reply_within_days', 'quote_within_days', 'min_margin', 'collect_within_days')),
  target numeric NOT NULL CHECK (target > 0),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON goals TO escal_app;
GRANT UPDATE (active) ON goals TO escal_app;
-- Accounting (founder, 17 Nov 2026). Deadlines: what is due, to whom, when; every one has a source (a record read, or a person's words). Money records: payments seen in the payment service (read only),
-- costs and bills; amounts in minor units; ext_id is the outside id, so reading the same payment twice never makes two records. Nothing is deleted.
CREATE TABLE deadlines (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('tax', 'licence', 'bill', 'utility', 'subscription', 'payment', 'other')),
  due_on date NOT NULL, owed_to text, amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0), currency text,
  source text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  decided_by text, decided_at timestamptz, note text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deadlines_by_due ON deadlines (tenant_id, status, due_on);
GRANT SELECT, INSERT ON deadlines TO escal_app;
GRANT UPDATE (status, decided_by, decided_at, note) ON deadlines TO escal_app;
-- Law and rules research (Session 19, founder 17 Nov 2026). A requirement is what a page the helper really opened says, with its address and the day it was read; what is not known is kept beside it.
-- Never "compliant": a person confirms, in their own words. A flag says a prepared item may touch a requirement; it is a pointer, not a ruling.
CREATE TABLE requirements (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), country text NOT NULL, topic text NOT NULL, what text NOT NULL,
  source_url text NOT NULL, read_on date NOT NULL, not_known text, status text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'confirmed', 'dismissed')),
  decided_by text, decided_at timestamptz, note text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX requirements_by_country ON requirements (tenant_id, country, status);
GRANT SELECT, INSERT ON requirements TO escal_app;
GRANT UPDATE (status, decided_by, decided_at, note) ON requirements TO escal_app;
CREATE TABLE requirement_flags (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), requirement_id uuid NOT NULL REFERENCES requirements(id),
  item text NOT NULL, why text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON requirement_flags TO escal_app;
-- Errands (founder, 22 Nov 2026): things only a person can do (register, open an account, file, sign), each a short list of steps. A step cites the public page a helper opened in that job, or says which professional to ask; the platform stamps the day it was read. "Done" is the person's word.
CREATE TABLE errands (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), country text NOT NULL, title text NOT NULL, why text NOT NULL,
  steps jsonb NOT NULL, not_known text, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX errands_by_status ON errands (tenant_id, status);
GRANT SELECT, INSERT ON errands TO escal_app;
GRANT UPDATE (steps, status) ON errands TO escal_app;
-- Lessons (Session 20): what was tried and what came of it, in general words only (no names or figures; seed/seed.ts refuses them). origin: 'own' (written here) or 'seed' (carried in from a seed file).
CREATE TABLE lessons (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  tried text NOT NULL, result text NOT NULL CHECK (result IN ('worked', 'failed')), advice text NOT NULL CHECK (advice IN ('repeat', 'avoid')),
  origin text NOT NULL DEFAULT 'own' CHECK (origin IN ('own', 'seed')), created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON lessons TO escal_app;
-- Objectives and moves (Session 23): what the business is aiming at, and what the operator did for it. A move's result is only a person's words (said, said_by); with none after its window it is "unknown".
CREATE TABLE objectives (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL, due_on date NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'met', 'dropped')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON objectives TO escal_app;
GRANT UPDATE (status) ON objectives TO escal_app;
CREATE TABLE moves (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), objective_id uuid REFERENCES objectives(id),
  task_id uuid, client_id uuid, what text NOT NULL, why text, window_days int NOT NULL,
  result text CHECK (result IS NULL OR result IN ('worked', 'failed')), said_by text, said text, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moves_by_objective ON moves (tenant_id, objective_id);
GRANT SELECT, INSERT ON moves TO escal_app;
GRANT UPDATE (result, said_by, said, decided_at) ON moves TO escal_app;
-- One owner, many businesses (Session 21): a person has one profile in each business; each row says which profile in which other business is the same person. Written on both sides.
CREATE TABLE owner_links (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL, other_tenant_id uuid NOT NULL REFERENCES tenants(id), other_profile_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, profile_id, other_tenant_id)
);
GRANT SELECT, INSERT ON owner_links TO escal_app;
CREATE TABLE money_records (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('payment_in', 'refund', 'payout', 'fee', 'cost', 'bill')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0), currency text NOT NULL, occurred_on date NOT NULL, party text, note text,
  source text NOT NULL, ext_id text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX money_records_ext ON money_records (tenant_id, ext_id) WHERE ext_id IS NOT NULL;
CREATE INDEX money_records_by_day ON money_records (tenant_id, occurred_on);
GRANT SELECT, INSERT ON money_records TO escal_app;
-- Machine portals (founder, 13 Nov 2026): a website the business uses that has no API. A helper can use it through a temporary cloud computer (browser), read-only.
-- The login is sealed in connection_secrets (connection_id). status: approved by an admin when added; paused/retired by an admin. Nothing is deleted.
CREATE TABLE portals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  url text NOT NULL,
  username text NOT NULL,
  extra_origins jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'paused', 'retired')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON portals TO escal_app;
GRANT UPDATE (status, extra_origins, username) ON portals TO escal_app;
-- One job on a portal: what was asked, how it was done (a recorded recipe replayed, or the model driving), what it found and which documents it stored.
CREATE TABLE portal_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  portal_id uuid,                                  -- null for a job on the helpers' own computer (kind = 'computer')
  kind text NOT NULL DEFAULT 'portal' CHECK (kind IN ('portal', 'computer')),
  recipe_id uuid,
  goal text NOT NULL,
  requested_by text NOT NULL,
  task_id uuid,
  thread_id uuid,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting_for_person', 'done', 'failed', 'stopped')),
  how text NOT NULL DEFAULT 'model' CHECK (how IN ('model', 'recipe', 'model_after_recipe')),
  answer text,
  steps jsonb NOT NULL DEFAULT '[]',
  document_ids jsonb NOT NULL DEFAULT '[]',
  blocked jsonb NOT NULL DEFAULT '[]',
  model_calls integer NOT NULL DEFAULT 0,
  sandbox_seconds numeric NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
GRANT SELECT, INSERT ON portal_runs TO escal_app;
GRANT UPDATE (thread_id, recipe_id, status, how, answer, steps, document_ids, blocked, model_calls, sandbox_seconds, error, finished_at) ON portal_runs TO escal_app;
-- A recorded way of doing a job on a portal: the steps of a run that worked, by what was clicked (its role and words), not by position. Proposed by a run, used
-- only after an admin approves it; if the site changes and a step cannot be found, it is marked broken and the model takes over again.
CREATE TABLE portal_recipes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  portal_id uuid NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  goal text NOT NULL,
  steps jsonb NOT NULL,
  files_expected integer NOT NULL DEFAULT 0,
  params jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'broken', 'retired')),
  source_run_id uuid,
  approved_by uuid,
  approved_at timestamptz,
  runs integer NOT NULL DEFAULT 0,
  failures integer NOT NULL DEFAULT 0,
  last_ok_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON portal_recipes TO escal_app;
GRANT UPDATE (status, approved_by, approved_at, runs, failures, last_ok_at) ON portal_recipes TO escal_app;
-- A question a helper puts to a person as a small form (founder, 13 Nov 2026): a sign-in, a one-time code, a date, a choice. The spec says what to ask; what the person
-- types is NEVER stored here (it goes to the waiting job in memory), only who answered and when. Secret fields are never prefilled.
CREATE TABLE form_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  run_id uuid,
  thread_id uuid,
  title text NOT NULL,
  spec jsonb NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'declined', 'expired')),
  answered_by uuid,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON form_requests TO escal_app;
GRANT UPDATE (status, answered_by, answered_at) ON form_requests TO escal_app;
-- The briefing room (founder, 21 Nov 2026): when the owner calls a briefing each helper reads the goal and either has a question (asking) or is clear. One row per question; the newest row of a helper is where it stands.
CREATE TABLE briefing_items (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  thread_id uuid NOT NULL,
  agent text NOT NULL,
  question text NOT NULL DEFAULT '',
  answer text,
  status text NOT NULL DEFAULT 'working' CHECK (status IN ('working', 'asking', 'answered', 'clear', 'failed')),
  closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON briefing_items TO escal_app;
GRANT UPDATE (question, answer, status, closed) ON briefing_items TO escal_app;
-- Desktop connector (Session 31, founder 24 Nov 2026): the owner's own computer dials OUT to the server. A key is shown once and kept only as a hash; a job is a typed request
-- (which agent, which folder NAME the owner gave on the computer, a brief, a time limit), never a command line. Nothing is deleted. change holds the reviewable diff; counts hold numbers only.
CREATE TABLE IF NOT EXISTS connector_keys (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  key_hash text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  last_seen_at timestamptz
);
GRANT SELECT, INSERT ON connector_keys TO escal_app;
GRANT UPDATE (revoked_at, last_seen_at) ON connector_keys TO escal_app;
CREATE TABLE IF NOT EXISTS local_jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('list_folder', 'agent')),
  agent text,
  folder text NOT NULL,
  brief text NOT NULL DEFAULT '',
  minutes integer NOT NULL DEFAULT 10,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'done', 'declined', 'refused', 'failed')),
  summary text,
  change text,
  counts jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
GRANT SELECT, INSERT ON local_jobs TO escal_app;
GRANT UPDATE (status, summary, change, counts, finished_at) ON local_jobs TO escal_app;
-- Snoozed Inbox cards (founder, 13 Nov 2026): a card the person cannot deal with now is hidden until a time and then simply reappears. Nothing is decided or deleted.
CREATE TABLE snoozes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('approval', 'alert')),
  ref_id uuid NOT NULL,
  until timestamptz NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON snoozes TO escal_app;

-- One unique code for everything the business makes or keeps, given by the Admin helper (agents/filing.ts). Given once; the app can add rows and read
-- them, never change or delete one (no UPDATE or DELETE grant). A code is never reused: the code and the thing it files are each unique.
CREATE TABLE filing_codes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  year integer NOT NULL,
  seq integer NOT NULL,
  code text NOT NULL,
  ref text NOT NULL,
  title text NOT NULL,
  folder text NOT NULL,
  filed_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, ref)
);
GRANT SELECT, INSERT ON filing_codes TO escal_app;

-- "Do this again every so often" for a client (founder, 14 Nov 2026): when it falls due, the Sales helper prepares the same order as last time as a PREVIEW, for one tap.
-- A rule never makes or sends anything by itself; it can be stopped, and it stops by itself if the client is Lost.
CREATE TABLE repeat_rules (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL,
  every_days integer NOT NULL CHECK (every_days BETWEEN 1 AND 366),
  month_day integer CHECK (month_day BETWEEN 1 AND 31), -- set for "every month": the same day of each month (a short month uses its last day)
  next_on date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, client_id) REFERENCES counterparties(tenant_id, id)
);
GRANT SELECT, INSERT ON repeat_rules TO escal_app;
GRANT UPDATE (status, next_on) ON repeat_rules TO escal_app;
CREATE INDEX chat_messages_by_thread ON chat_messages (tenant_id, thread_id, seq);
-- The text of every stored document in pieces, for ranked full-text search (founder, 11 Nov 2026: top-tier context). Derived data: the original file is
-- the record, this only lets a helper find the right passage. Never changed, only added to.
CREATE TABLE document_chunks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL,
  seq integer NOT NULL,
  first_line integer NOT NULL,
  body text NOT NULL CHECK (body <> ''),
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED,
  UNIQUE (tenant_id, document_id, seq),
  FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents(tenant_id, id)
);
CREATE INDEX document_chunks_search ON document_chunks USING GIN (tsv);
GRANT SELECT, INSERT ON document_chunks TO escal_app;
GRANT SELECT, INSERT ON chat_messages, chat_threads, chat_summaries TO escal_app;
GRANT UPDATE (tokens_after) ON chat_summaries TO escal_app;
GRANT UPDATE (workflow_id, client_id, title, deleted_at) ON chat_threads TO escal_app;
GRANT SELECT, INSERT, UPDATE ON client_access, session_jobs, client_payments TO escal_app;
GRANT SELECT, INSERT ON jobs, job_links TO escal_app;
GRANT UPDATE (stage, status, closed_at) ON jobs TO escal_app;
GRANT SELECT, INSERT, UPDATE ON strategy_nodes, research_jobs, agent_tasks TO escal_app;
GRANT UPDATE (status, approved_by, trust_level, risk_tier, retired_reason) ON memory_items TO escal_app;
GRANT UPDATE (affected_outputs) ON correction_events TO escal_app;
GRANT SELECT, INSERT ON memory_usage, inbox_items, agent_outputs, privacy_rules TO escal_app;
GRANT UPDATE (active) ON privacy_rules TO escal_app;
GRANT UPDATE (output_sent) ON memory_usage TO escal_app;
GRANT UPDATE (status, resolution, decided_by, decided_at) ON inbox_items TO escal_app;
-- No DELETE on memory, documents or corrections: archiving is the only way out (founder, 5 Nov 2026). A legal erasure path comes separately.
GRANT UPDATE (revoked_at) ON delegations TO escal_app;
GRANT SELECT, INSERT ON jev_predictions TO escal_app;
GRANT UPDATE (human_label) ON jev_predictions TO escal_app;
GRANT UPDATE (status, escalated_at, decided_by, decision, reason, edited_after, decided_at, via_delegation, applied_at) ON approvals TO escal_app;
GRANT SELECT ON auto_approval_rules TO escal_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO escal_app;
`;
