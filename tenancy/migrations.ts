import type { Queryable } from './dal.ts';

// Brings a database made from an older schema.ts up to date. A new database does not need it (schema.ts is already current).
// Every statement is safe to run again, so run all of them, in order, as the database owner. New changes go on the end.
export const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: 'main workflow, 4 Nov 2026',
    sql: `
      ALTER TABLE workflows ADD COLUMN IF NOT EXISTS is_main boolean NOT NULL DEFAULT false;
      CREATE UNIQUE INDEX IF NOT EXISTS one_main_workflow ON workflows (tenant_id) WHERE is_main;
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_label_check;
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_label_check CHECK (label IN ('unverified', 'question', 'complete', 'summary', 'state'));`,
  },
  {
    name: 'nothing is lost or deleted, 5 Nov 2026',
    sql: `
      ALTER TABLE source_documents DROP CONSTRAINT IF EXISTS source_documents_type_check;
      ALTER TABLE source_documents ADD CONSTRAINT source_documents_type_check CHECK (type IN ('eml', 'pdf', 'xlsx', 'image', 'text', 'opaque'));
      ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS processing text NOT NULL DEFAULT 'stored';
      ALTER TABLE source_documents DROP CONSTRAINT IF EXISTS source_documents_processing_check;
      ALTER TABLE source_documents ADD CONSTRAINT source_documents_processing_check CHECK (processing IN ('stored', 'extracted', 'failed', 'unreadable', 'duplicate'));
      ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS text_hash text;
      ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS duplicate_of uuid;
      -- Documents read before this existed were read: tell the retry queue so it does not read them again.
      UPDATE source_documents SET processing = 'extracted' WHERE extracted_content IS NOT NULL AND processing = 'stored';
      ALTER TABLE memory_items ADD COLUMN IF NOT EXISTS retired_reason text;
      ALTER TABLE memory_items DROP CONSTRAINT IF EXISTS memory_items_status_check;
      ALTER TABLE memory_items ADD CONSTRAINT memory_items_status_check CHECK (status IN ('proposed', 'current', 'superseded', 'rejected', 'conflict', 'retired'));
      ALTER TABLE inbox_items DROP CONSTRAINT IF EXISTS inbox_items_kind_check;
      ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_kind_check CHECK (kind IN ('memory_approval', 'conflict', 'affected_by_correction', 'tidy_up'));
      REVOKE DELETE ON memory_items, correction_events, source_documents FROM escal_app;
      GRANT UPDATE (extracted_content, processing) ON source_documents TO escal_app;
      GRANT UPDATE (status, approved_by, trust_level, risk_tier, retired_reason) ON memory_items TO escal_app;`,
  },
  {
    name: 'mailbox connections, 5 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS connection_secrets (
        tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL, ciphertext text,
        updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, connection_id));
      CREATE TABLE IF NOT EXISTS mailboxes (
        tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL,
        auth text NOT NULL CHECK (auth IN ('password', 'google', 'microsoft')), host text NOT NULL, port integer NOT NULL DEFAULT 993,
        username text NOT NULL, folders jsonb NOT NULL DEFAULT '[]', cursors jsonb NOT NULL DEFAULT '{}',
        last_pull_at timestamptz, last_error text, PRIMARY KEY (tenant_id, connection_id));
      CREATE TABLE IF NOT EXISTS mail_messages (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL, provider text NOT NULL,
        folder text NOT NULL, uid bigint NOT NULL, message_id text NOT NULL, document_id uuid NOT NULL,
        UNIQUE (tenant_id, connection_id, message_id));
      CREATE TABLE IF NOT EXISTS oauth_states (
        tenant_id uuid NOT NULL REFERENCES tenants(id), state_hash text NOT NULL, profile_id uuid NOT NULL, provider text NOT NULL,
        username text NOT NULL, verifier text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), used_at timestamptz,
        PRIMARY KEY (tenant_id, state_hash));
      GRANT SELECT, INSERT ON connection_secrets, mailboxes, mail_messages, oauth_states TO escal_app;
      GRANT UPDATE (ciphertext, updated_at) ON connection_secrets TO escal_app;
      GRANT UPDATE (folders, cursors, last_pull_at, last_error) ON mailboxes TO escal_app;
      GRANT UPDATE (used_at) ON oauth_states TO escal_app;`,
  },
  {
    name: 'privacy rules and withheld memory, 5 Nov 2026',
    sql: `
      ALTER TABLE memory_items DROP CONSTRAINT IF EXISTS memory_items_status_check;
      ALTER TABLE memory_items ADD CONSTRAINT memory_items_status_check CHECK (status IN ('proposed', 'current', 'superseded', 'rejected', 'conflict', 'retired', 'withheld'));
      CREATE TABLE IF NOT EXISTS privacy_rules (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), rule text NOT NULL CHECK (rule <> ''),
        active boolean NOT NULL DEFAULT true, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE jev_predictions DROP CONSTRAINT IF EXISTS jev_predictions_kind_check;
      ALTER TABLE jev_predictions ADD CONSTRAINT jev_predictions_kind_check CHECK (kind IN ('routing', 'risk_tier', 'confidence', 'classification'));
      GRANT SELECT, INSERT ON privacy_rules TO escal_app;
      GRANT UPDATE (active) ON privacy_rules TO escal_app;`,
  },
  {
    name: 'evidence-first drafting and shadow mode, 6 Nov 2026',
    sql: `
      ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS sent_folders jsonb NOT NULL DEFAULT '[]';
      ALTER TABLE mail_messages ADD COLUMN IF NOT EXISTS sender text;
      ALTER TABLE mail_messages ADD COLUMN IF NOT EXISTS thread_key text;
      ALTER TABLE mail_messages ADD COLUMN IF NOT EXISTS sent_at timestamptz NOT NULL DEFAULT now();
      ALTER TABLE inbox_items ALTER COLUMN memory_item_id DROP NOT NULL;
      ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS ref_id uuid;
      ALTER TABLE inbox_items DROP CONSTRAINT IF EXISTS inbox_items_kind_check;
      ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_kind_check CHECK (kind IN ('memory_approval', 'conflict', 'affected_by_correction', 'tidy_up', 'step_question', 'shadow_difference', 'done_by_hand'));
      CREATE TABLE IF NOT EXISTS step_reviews (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), workflow_version_id uuid NOT NULL, step_id text NOT NULL,
        evidence text, sources jsonb NOT NULL DEFAULT '[]', answer text CHECK (answer IN ('yes', 'change', 'not_sure')), answered_at timestamptz,
        UNIQUE (tenant_id, workflow_version_id, step_id), FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id));
      CREATE TABLE IF NOT EXISTS shadow_runs (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), workflow_version_id uuid NOT NULL, run_id uuid NOT NULL,
        thread_key text NOT NULL, proposal jsonb NOT NULL,
        status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'same', 'different', 'undecided', 'none_seen')),
        human_ref text, resolution text CHECK (resolution IN ('mine', 'theirs', 'both', 'same')),
        created_at timestamptz NOT NULL DEFAULT now(), compared_at timestamptz,
        FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id), FOREIGN KEY (tenant_id, run_id) REFERENCES runs(tenant_id, id));
      CREATE TABLE IF NOT EXISTS done_by_hand (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), source_ref text NOT NULL, thread_key text,
        normal text CHECK (normal IN ('yes', 'no')), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, source_ref));
      GRANT UPDATE (folders, cursors, last_pull_at, last_error, sent_folders) ON mailboxes TO escal_app;
      GRANT SELECT, INSERT ON step_reviews, shadow_runs, done_by_hand TO escal_app;
      GRANT UPDATE (answer, answered_at) ON step_reviews TO escal_app;
      GRANT UPDATE (status, human_ref, resolution, compared_at) ON shadow_runs TO escal_app;
      GRANT UPDATE (normal) ON done_by_hand TO escal_app;`,
  },
  {
    name: 'tasks for steps done by a person, 6 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_tasks (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), run_id uuid NOT NULL, step_id text NOT NULL, label text NOT NULL,
        mode text NOT NULL CHECK (mode IN ('assisted', 'manual')), owner text NOT NULL CHECK (owner IN ('admin', 'employee')),
        due_at timestamptz NOT NULL, evidence_kinds jsonb NOT NULL, prepared text,
        status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped')),
        evidence_ref text, candidate_ref text, override_reason text, closed_by text, closed_at timestamptz,
        reminded_owner_at timestamptz, reminded_admin_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (tenant_id, run_id, step_id));
      GRANT SELECT, INSERT ON workflow_tasks TO escal_app;
      GRANT UPDATE (status, evidence_ref, candidate_ref, override_reason, closed_by, closed_at, reminded_owner_at, reminded_admin_at) ON workflow_tasks TO escal_app;`,
  },
  {
    name: 'public pages the platform may read, 6 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS web_sites (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), host text NOT NULL CHECK (host <> ''),
        active boolean NOT NULL DEFAULT true, needs_person boolean NOT NULL DEFAULT false, added_by uuid NOT NULL,
        last_read_at timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, host));
      GRANT SELECT, INSERT ON web_sites TO escal_app;
      GRANT UPDATE (active, needs_person, last_read_at, last_error) ON web_sites TO escal_app;`,
  },
  {
    name: 'one-tap links, 6 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS digest_links (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), token_hash text NOT NULL, profile_id uuid NOT NULL,
        action text NOT NULL CHECK (action IN ('approve_routine', 'task_candidate')), target_id uuid, expires_at timestamptz NOT NULL,
        used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, token_hash));
      GRANT SELECT, INSERT ON digest_links TO escal_app;
      GRANT UPDATE (used_at) ON digest_links TO escal_app;`,
  },
  {
    name: 'six helpers, 6 Nov 2026',
    sql: `
      ALTER TABLE chat_threads DROP CONSTRAINT IF EXISTS chat_threads_agent_check;
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_agent_check;
      ALTER TABLE agent_outputs DROP CONSTRAINT IF EXISTS agent_outputs_agent_check;
      UPDATE chat_threads SET agent = 'builder' WHERE agent = 'ops';
      UPDATE chat_threads SET agent = 'sales' WHERE agent = 'customer_service';
      UPDATE chat_messages SET agent = 'builder' WHERE agent = 'ops';
      UPDATE chat_messages SET agent = 'sales' WHERE agent = 'customer_service';
      UPDATE agent_outputs SET agent = 'builder' WHERE agent = 'ops';
      UPDATE agent_outputs SET agent = 'sales' WHERE agent = 'customer_service';
      ALTER TABLE chat_threads ADD CONSTRAINT chat_threads_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));
      ALTER TABLE agent_outputs ADD CONSTRAINT agent_outputs_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));`,
  },
  {
    name: 'helpers with their own work, 7 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS agent_tasks (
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
        node_id uuid,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      );
      
      GRANT SELECT, INSERT, UPDATE ON agent_tasks TO escal_app;`,
  },
  {
    name: 'a chat for each client, 8 Nov 2026',
    sql: `
      ALTER TABLE counterparties ADD COLUMN IF NOT EXISTS stage text;
      ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS client_id uuid;
      ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS workflow_id uuid;
      GRANT UPDATE (workflow_id) ON chat_threads TO escal_app;
      -- There is no single main workflow any more (founder, 8 Nov 2026).
      DROP INDEX IF EXISTS one_main_workflow;
      ALTER TABLE workflows DROP COLUMN IF EXISTS is_main;
      CREATE TABLE IF NOT EXISTS client_access (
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
      GRANT SELECT, INSERT, UPDATE ON client_access TO escal_app;
      ALTER TABLE memory_items ADD COLUMN IF NOT EXISTS thread_id uuid;
      CREATE TABLE IF NOT EXISTS session_jobs (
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
      GRANT SELECT, INSERT, UPDATE ON session_jobs TO escal_app;
      ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS approval_id uuid;
      ALTER TABLE counterparties ADD COLUMN IF NOT EXISTS email text;
      CREATE UNIQUE INDEX IF NOT EXISTS one_client_per_email ON counterparties (tenant_id, lower(email)) WHERE email IS NOT NULL;
      ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS thread_id uuid;
      CREATE TABLE IF NOT EXISTS client_payments (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id),
        counterparty_id uuid NOT NULL,
        amount numeric,
        currency text,
        note text,
        status text NOT NULL CHECK (status IN ('received', 'awaiting_check', 'confirmed', 'not_received')),
        marked_by uuid NOT NULL,
        marked_at timestamptz NOT NULL DEFAULT now(),
        checked_by uuid,
        checked_at timestamptz,
        FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id)
      );
      GRANT SELECT, INSERT, UPDATE ON client_payments TO escal_app;
      -- A version goes live only through an admin's approved activation (restores the strict rule).
      CREATE OR REPLACE FUNCTION guard_version_status() RETURNS trigger LANGUAGE plpgsql AS $$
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
      END $$;`,
  },
  {
    name: 'workplace files and calendar, 9 Nov 2026',
    sql: `
      ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'mail';
      CREATE TABLE IF NOT EXISTS workplace_accounts (
        tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL, auth text NOT NULL, username text NOT NULL,
        files jsonb NOT NULL DEFAULT '[]', calendars jsonb NOT NULL DEFAULT '[]', cursors jsonb NOT NULL DEFAULT '{}',
        last_sync_at timestamptz, last_error text, PRIMARY KEY (tenant_id, connection_id));
      CREATE TABLE IF NOT EXISTS workplace_files (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL, provider text NOT NULL,
        file_id text NOT NULL, revision text NOT NULL, name text NOT NULL, document_id uuid NOT NULL, read_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (tenant_id, connection_id, file_id, revision));
      CREATE TABLE IF NOT EXISTS workplace_events (
        tenant_id uuid NOT NULL REFERENCES tenants(id), connection_id uuid NOT NULL, event_id text NOT NULL, version text NOT NULL,
        memory_item_id uuid, PRIMARY KEY (tenant_id, connection_id, event_id));
      GRANT SELECT, INSERT ON workplace_accounts, workplace_files, workplace_events TO escal_app;
      GRANT UPDATE (files, calendars, cursors, last_sync_at, last_error) ON workplace_accounts TO escal_app;
      GRANT UPDATE (version, memory_item_id) ON workplace_events TO escal_app;`,
  },
  {
    name: 'one job record, 9 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS jobs (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), counterparty_id uuid NOT NULL,
        reference text NOT NULL CHECK (reference <> ''), title text NOT NULL DEFAULT '', stage text NOT NULL,
        status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
        opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
        UNIQUE (tenant_id, id), UNIQUE (tenant_id, reference),
        FOREIGN KEY (tenant_id, counterparty_id) REFERENCES counterparties(tenant_id, id));
      CREATE TABLE IF NOT EXISTS job_links (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), job_id uuid NOT NULL,
        kind text NOT NULL CHECK (kind IN ('enquiry', 'document', 'quote', 'approval', 'order_check', 'run', 'task')),
        ref uuid NOT NULL, source text NOT NULL CHECK (source <> ''), created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (tenant_id, job_id, kind, ref), FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id));
      CREATE UNIQUE INDEX IF NOT EXISTS one_open_job_per_client ON jobs (tenant_id, counterparty_id) WHERE status = 'open';
      GRANT SELECT, INSERT ON jobs, job_links TO escal_app;
      GRANT UPDATE (stage, status, closed_at) ON jobs TO escal_app;
      ALTER TABLE inbox_items DROP CONSTRAINT IF EXISTS inbox_items_kind_check;
      ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_kind_check CHECK (kind IN ('memory_approval', 'conflict', 'affected_by_correction', 'tidy_up', 'step_question', 'shadow_difference', 'done_by_hand', 'job_question'));`,
  },
  {
    name: 'price age, 10 Nov 2026',
    sql: `ALTER TABLE prices ADD COLUMN IF NOT EXISTS confirmed_at timestamptz NOT NULL DEFAULT now();`,
  },
  {
    name: 'a chat becomes a client chat in place, 10 Nov 2026',
    sql: `GRANT UPDATE (workflow_id, client_id, title) ON chat_threads TO escal_app;`,
  },
  {
    name: 'compacting a chat, 10 Nov 2026',
    sql: `
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_label_check;
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_label_check CHECK (label IN ('unverified', 'question', 'complete', 'summary', 'state'));
      CREATE TABLE IF NOT EXISTS chat_summaries (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), thread_id uuid NOT NULL, upto_seq bigint NOT NULL,
        content text NOT NULL CHECK (content <> ''), tokens_before integer NOT NULL DEFAULT 0, tokens_after integer NOT NULL DEFAULT 0,
        auto boolean NOT NULL DEFAULT false, calls integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (tenant_id, thread_id, upto_seq));
      GRANT SELECT, INSERT ON chat_summaries TO escal_app;
      GRANT UPDATE (tokens_after) ON chat_summaries TO escal_app;`,
  },
  {
    name: 'a seventh helper, the Secretary, and meeting actions, 11 Nov 2026',
    sql: `
      ALTER TABLE chat_threads DROP CONSTRAINT IF EXISTS chat_threads_agent_check;
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_agent_check;
      ALTER TABLE agent_outputs DROP CONSTRAINT IF EXISTS agent_outputs_agent_check;
      ALTER TABLE chat_threads ADD CONSTRAINT chat_threads_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));
      ALTER TABLE agent_outputs ADD CONSTRAINT agent_outputs_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy'));
      CREATE TABLE IF NOT EXISTS meeting_actions (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), thread_id uuid, document_id uuid NOT NULL,
        task text NOT NULL CHECK (task <> ''), owner_said text, owner_profile_id uuid, due_said text, due_on date,
        source_lines text NOT NULL CHECK (source_lines <> ''), status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
        created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz, done_by uuid);
      GRANT SELECT, INSERT ON meeting_actions TO escal_app;
      GRANT UPDATE (owner_profile_id, due_on, status, done_at, done_by) ON meeting_actions TO escal_app;`,
  },
  {
    name: 'an index for the messages of one chat, 11 Nov 2026',
    sql: `CREATE INDEX IF NOT EXISTS chat_messages_by_thread ON chat_messages (tenant_id, thread_id, seq);`,
  },
  {
    name: 'searchable document text, 11 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS document_chunks (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), document_id uuid NOT NULL, seq integer NOT NULL, first_line integer NOT NULL,
        body text NOT NULL CHECK (body <> ''), tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED,
        UNIQUE (tenant_id, document_id, seq), FOREIGN KEY (tenant_id, document_id) REFERENCES source_documents(tenant_id, id));
      CREATE INDEX IF NOT EXISTS document_chunks_search ON document_chunks USING GIN (tsv);
      GRANT SELECT, INSERT ON document_chunks TO escal_app;`,
  },
  {
    name: 'alerts from the recurring checks of the helpers, 12 Nov 2026',
    sql: `
CREATE TABLE IF NOT EXISTS loop_alerts (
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
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  snooze_until timestamptz,
  raised_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid
);
GRANT SELECT, INSERT ON loop_alerts TO escal_app;
GRANT UPDATE (status, snooze_until, resolved_at, resolved_by) ON loop_alerts TO escal_app;
CREATE INDEX IF NOT EXISTS loop_alerts_by_loop ON loop_alerts (tenant_id, loop, key);
`,
  },
  {
    name: 'plan and state of each pass of a recurring check, and a not-useful mute, 12 Nov 2026',
    sql: `
ALTER TABLE loop_alerts DROP CONSTRAINT IF EXISTS loop_alerts_status_check;
ALTER TABLE loop_alerts ADD CONSTRAINT loop_alerts_status_check CHECK (status IN ('open', 'done', 'dismissed'));
CREATE TABLE IF NOT EXISTS loop_runs (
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
CREATE INDEX IF NOT EXISTS loop_runs_by_loop ON loop_runs (tenant_id, loop, seq);
`,
  },
  {
    name: 'a recorded plan on every helper job, 12 Nov 2026',
    sql: `ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS plan jsonb NOT NULL DEFAULT '[]';`,
  },
  {
    name: 'one-tap link for routine changes, 13 Nov 2026',
    sql: `ALTER TABLE digest_links DROP CONSTRAINT IF EXISTS digest_links_action_check;
ALTER TABLE digest_links ADD CONSTRAINT digest_links_action_check CHECK (action IN ('approve_routine', 'approve_safe', 'task_candidate'));`,
  },
  {
    name: 'the text of a picture or PDF, kept with the document, 13 Nov 2026',
    sql: `ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS transcript text;
GRANT UPDATE (transcript) ON source_documents TO escal_app;`,
  },
  {
    name: 'orders to suppliers, 13 Nov 2026',
    sql: `
CREATE TABLE IF NOT EXISTS supplier_orders (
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
CREATE INDEX IF NOT EXISTS supplier_orders_by_quote ON supplier_orders (tenant_id, quote_id, supplier_id);
`,
  },
  {
    name: 'goals, 13 Nov 2026',
    sql: `
CREATE TABLE IF NOT EXISTS goals (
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
`,
  },
  {
    name: 'machine portals, 13 Nov 2026',
    sql: `
-- Machine portals (founder, 13 Nov 2026): a website the business uses that has no API. A helper can use it through a temporary cloud computer (browser), read-only.
-- The login is sealed in connection_secrets (connection_id). status: approved by an admin when added; paused/retired by an admin. Nothing is deleted.
CREATE TABLE IF NOT EXISTS portals (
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
CREATE TABLE IF NOT EXISTS portal_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  portal_id uuid NOT NULL,
  recipe_id uuid,
  goal text NOT NULL,
  requested_by text NOT NULL,
  task_id uuid,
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
GRANT UPDATE (recipe_id, status, how, answer, steps, document_ids, blocked, model_calls, sandbox_seconds, error, finished_at) ON portal_runs TO escal_app;
-- A recorded way of doing a job on a portal: the steps of a run that worked, by what was clicked (its role and words), not by position. Proposed by a run, used
-- only after an admin approves it; if the site changes and a step cannot be found, it is marked broken and the model takes over again.
CREATE TABLE IF NOT EXISTS portal_recipes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  portal_id uuid NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  goal text NOT NULL,
  steps jsonb NOT NULL,
  files_expected integer NOT NULL DEFAULT 0,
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
-- A run that needs a person (a one-time code). The code itself is never stored: it goes from the person to the waiting run in memory and is typed by the platform.
CREATE TABLE IF NOT EXISTS portal_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  run_id uuid NOT NULL,
  question text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'declined', 'expired')),
  answered_by uuid,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON portal_requests TO escal_app;
GRANT UPDATE (status, answered_by, answered_at) ON portal_requests TO escal_app;
`,
  },
  {
    name: 'forms and recipe parameters, 13 Nov 2026',
    sql: `
-- A question a helper puts to a person as a small form (founder, 13 Nov 2026): a sign-in, a one-time code, a date, a choice. The spec says what to ask; what the person
-- types is NEVER stored here (it goes to the waiting job in memory), only who answered and when. Secret fields are never prefilled.
CREATE TABLE IF NOT EXISTS form_requests (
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
ALTER TABLE portal_recipes ADD COLUMN IF NOT EXISTS params jsonb NOT NULL DEFAULT '[]';
ALTER TABLE portal_runs ADD COLUMN IF NOT EXISTS thread_id uuid;
GRANT UPDATE (thread_id) ON portal_runs TO escal_app;
ALTER TABLE portal_runs ALTER COLUMN portal_id DROP NOT NULL;
ALTER TABLE portal_runs ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'portal';
ALTER TABLE portal_runs DROP CONSTRAINT IF EXISTS portal_runs_kind_check;
ALTER TABLE portal_runs ADD CONSTRAINT portal_runs_kind_check CHECK (kind IN ('portal', 'computer'));
-- Snoozed Inbox cards (founder, 13 Nov 2026): a card the person cannot deal with now is hidden until a time and then simply reappears. Nothing is decided or deleted.
CREATE TABLE IF NOT EXISTS snoozes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('approval', 'alert')),
  ref_id uuid NOT NULL,
  until timestamptz NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON snoozes TO escal_app;
GRANT UPDATE (username) ON portals TO escal_app;
`,
  },
  {
    name: 'filing codes, 13 Nov 2026',
    sql: `
      -- One unique code for everything the business makes or keeps, given by the Admin helper. Given once; the app can add rows and read them, never change or delete one.
      CREATE TABLE IF NOT EXISTS filing_codes (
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
      GRANT SELECT, INSERT ON filing_codes TO escal_app;`,
  },
  {
    name: 'repeat rules, 14 Nov 2026',
    sql: `
      -- "Do this again every so often" for a client: when it falls due a preview of the same order is prepared. Never makes or sends anything by itself.
      CREATE TABLE IF NOT EXISTS repeat_rules (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id),
        client_id uuid NOT NULL,
        every_days integer NOT NULL CHECK (every_days BETWEEN 1 AND 366),
        month_day integer CHECK (month_day BETWEEN 1 AND 31),
        next_on date NOT NULL,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped')),
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (tenant_id, client_id) REFERENCES counterparties(tenant_id, id)
      );
      GRANT SELECT, INSERT ON repeat_rules TO escal_app;
      GRANT UPDATE (status, next_on) ON repeat_rules TO escal_app;`,
  },
  {
    name: 'helper jobs: priority and numbered workers, 14 Nov 2026',
    sql: `
      ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS priority smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3);
      ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS worker integer;
      ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS started_at timestamptz;`,
  },
  {
    name: 'artifacts: diagrams and documents the helpers make, 16 Nov 2026',
    sql: `
CREATE TABLE IF NOT EXISTS artifacts (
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
CREATE INDEX IF NOT EXISTS artifacts_by_tenant ON artifacts (tenant_id, created_at);`,
  },
  {
    name: 'repeat rules: same day of the month, 14 Nov 2026',
    sql: `ALTER TABLE repeat_rules ADD COLUMN IF NOT EXISTS month_day integer CHECK (month_day BETWEEN 1 AND 31);`,
  },
  {
    name: 'organisations: join code, personal space, join requests, 17 Nov 2026',
    sql: `
      ALTER TABLE tenants ADD COLUMN IF NOT EXISTS join_code text UNIQUE;
      ALTER TABLE tenants ADD COLUMN IF NOT EXISTS personal boolean NOT NULL DEFAULT false;
      GRANT UPDATE (name, join_code, personal) ON tenants TO escal_app;
      CREATE TABLE IF NOT EXISTS join_requests (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), profile_id uuid NOT NULL, from_tenant_id uuid NOT NULL REFERENCES tenants(id),
        name text NOT NULL, email text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
        created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by uuid);
      CREATE UNIQUE INDEX IF NOT EXISTS join_requests_one_open ON join_requests (profile_id) WHERE status = 'pending';
      GRANT SELECT, INSERT ON join_requests TO escal_app;
      GRANT UPDATE (status, decided_at, decided_by) ON join_requests TO escal_app;`,
  },
  {
    name: 'a join request can be cancelled, 17 Nov 2026',
    sql: `
      ALTER TABLE join_requests DROP CONSTRAINT IF EXISTS join_requests_status_check;
      ALTER TABLE join_requests ADD CONSTRAINT join_requests_status_check CHECK (status IN ('pending', 'approved', 'declined', 'cancelled'));`,
  },
  {
    name: 'an alert that comes up again is brought to the top, not made twice, 17 Nov 2026',
    sql: `
      ALTER TABLE loop_alerts ADD COLUMN IF NOT EXISTS bumped_at timestamptz;
      ALTER TABLE loop_alerts ADD COLUMN IF NOT EXISTS times integer NOT NULL DEFAULT 1;
      GRANT UPDATE (summary, reason, link, draft, urgent, bumped_at, times) ON loop_alerts TO escal_app;`,
  },
  {
    name: 'the accounting helper, its deadlines and money records, 17 Nov 2026',
    sql: `
      ALTER TABLE chat_threads DROP CONSTRAINT IF EXISTS chat_threads_agent_check;
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_agent_check;
      ALTER TABLE agent_outputs DROP CONSTRAINT IF EXISTS agent_outputs_agent_check;
      ALTER TABLE chat_threads ADD CONSTRAINT chat_threads_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));
      ALTER TABLE agent_outputs ADD CONSTRAINT agent_outputs_agent_check CHECK (agent IN ('builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));
      CREATE TABLE IF NOT EXISTS deadlines (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), title text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('tax', 'licence', 'bill', 'utility', 'subscription', 'payment', 'other')),
        due_on date NOT NULL, owed_to text, amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0), currency text,
        source text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
        decided_by text, decided_at timestamptz, note text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS deadlines_by_due ON deadlines (tenant_id, status, due_on);
      GRANT SELECT, INSERT ON deadlines TO escal_app;
      GRANT UPDATE (status, decided_by, decided_at, note) ON deadlines TO escal_app;
      CREATE TABLE IF NOT EXISTS money_records (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
        kind text NOT NULL CHECK (kind IN ('payment_in', 'refund', 'payout', 'fee', 'cost', 'bill')),
        amount_minor bigint NOT NULL CHECK (amount_minor >= 0), currency text NOT NULL, occurred_on date NOT NULL, party text, note text,
        source text NOT NULL, ext_id text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE UNIQUE INDEX IF NOT EXISTS money_records_ext ON money_records (tenant_id, ext_id) WHERE ext_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS money_records_by_day ON money_records (tenant_id, occurred_on);
      GRANT SELECT, INSERT ON money_records TO escal_app;`,
  },
  {
    // Must stay AFTER every migration that re-adds these checks: the Builder is gone (founder, 17 Nov 2026), so what it made and said now belongs to the Admin, and the checks no longer allow it.
    name: 'the Builder helper is removed: its chats, messages and outputs go to the Admin, 17 Nov 2026',
    sql: `
      ALTER TABLE chat_threads DROP CONSTRAINT IF EXISTS chat_threads_agent_check;
      ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_agent_check;
      ALTER TABLE agent_outputs DROP CONSTRAINT IF EXISTS agent_outputs_agent_check;
      UPDATE chat_threads SET agent = 'admin' WHERE agent = 'builder';
      UPDATE chat_messages SET agent = 'admin' WHERE agent = 'builder';
      UPDATE agent_outputs SET agent = 'admin' WHERE agent = 'builder';
      ALTER TABLE chat_threads ADD CONSTRAINT chat_threads_agent_check CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));
      ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_agent_check CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));
      ALTER TABLE agent_outputs ADD CONSTRAINT agent_outputs_agent_check CHECK (agent IN ('sales', 'admin', 'secretary', 'marketing', 'research', 'strategy', 'accounting'));`,
  },
  {
    // The workflow engine was removed (founder, 17 Nov 2026): a new approval or output has no workflow. The old workflow tables are kept as they are (history; nothing is deleted); nothing writes to them.
    name: 'approvals and outputs no longer need a workflow, 17 Nov 2026',
    sql: `
      ALTER TABLE approvals ALTER COLUMN workflow_id DROP NOT NULL;
      ALTER TABLE agent_outputs ALTER COLUMN workflow_id DROP NOT NULL;`,
  },
  {
    name: 'law and rules research: requirements and flags, 17 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS requirements (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), country text NOT NULL, topic text NOT NULL, what text NOT NULL,
        source_url text NOT NULL, read_on date NOT NULL, not_known text, status text NOT NULL DEFAULT 'unconfirmed' CHECK (status IN ('unconfirmed', 'confirmed', 'dismissed')),
        decided_by text, decided_at timestamptz, note text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS requirements_by_country ON requirements (tenant_id, country, status);
      GRANT SELECT, INSERT ON requirements TO escal_app;
      GRANT UPDATE (status, decided_by, decided_at, note) ON requirements TO escal_app;
      CREATE TABLE IF NOT EXISTS requirement_flags (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), requirement_id uuid NOT NULL REFERENCES requirements(id),
        item text NOT NULL, why text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      GRANT SELECT, INSERT ON requirement_flags TO escal_app;`,
  },
  {
    name: 'errands: steps only a person can do, 22 Nov 2026',
    sql: `
      CREATE TABLE IF NOT EXISTS errands (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), country text NOT NULL, title text NOT NULL, why text NOT NULL,
        steps jsonb NOT NULL, not_known text, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
        created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS errands_by_status ON errands (tenant_id, status);
      GRANT SELECT, INSERT ON errands TO escal_app;
      GRANT UPDATE (steps, status) ON errands TO escal_app;`,
  },
  {
    name: 'lessons for seeds (session 20)',
    sql: `CREATE TABLE IF NOT EXISTS lessons (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
        tried text NOT NULL, result text NOT NULL CHECK (result IN ('worked', 'failed')), advice text NOT NULL CHECK (advice IN ('repeat', 'avoid')),
        origin text NOT NULL DEFAULT 'own' CHECK (origin IN ('own', 'seed')), created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      GRANT SELECT, INSERT ON lessons TO escal_app;`,
  },
  {
    name: 'real address for a linked profile (session 21)',
    sql: `ALTER TABLE profiles ADD COLUMN IF NOT EXISTS contact_email text;`,
  },
  {
    name: 'one owner, many businesses (session 21)',
    sql: `CREATE TABLE IF NOT EXISTS owner_links (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  profile_id uuid NOT NULL, other_tenant_id uuid NOT NULL REFERENCES tenants(id), other_profile_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (tenant_id, profile_id, other_tenant_id)
);
GRANT SELECT, INSERT ON owner_links TO escal_app;`,
  },
  {
    name: 'objectives and moves (session 23)',
    sql: `CREATE TABLE IF NOT EXISTS objectives (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL, due_on date NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'met', 'dropped')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON objectives TO escal_app;
GRANT UPDATE (status) ON objectives TO escal_app;
CREATE TABLE IF NOT EXISTS moves (
  id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), objective_id uuid NOT NULL REFERENCES objectives(id),
  task_id uuid, client_id uuid, what text NOT NULL, why text, window_days int NOT NULL,
  result text CHECK (result IS NULL OR result IN ('worked', 'failed')), said_by text, said text, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS moves_by_objective ON moves (tenant_id, objective_id);
GRANT SELECT, INSERT ON moves TO escal_app;
GRANT UPDATE (result, said_by, said, decided_at) ON moves TO escal_app;`,
  },
  {
    name: 'helper jobs: retries (session 26)',
    sql: `ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS not_before timestamptz;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;`,
  },
  {
    name: 'moves know their client (session 23)',
    sql: `ALTER TABLE moves ADD COLUMN IF NOT EXISTS client_id uuid;`,
  },
  {
    name: 'a move can belong to a client case with no objective (20 Nov 2026)',
    sql: `ALTER TABLE moves ALTER COLUMN objective_id DROP NOT NULL;`,
  },
  {
    name: 'a session can be deleted: hidden, never erased (22 Nov 2026)',
    sql: `ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
GRANT UPDATE (deleted_at) ON chat_threads TO escal_app;`,
  },
  {
    name: 'desktop connector (24 Nov 2026)',
    sql: `-- Desktop connector (Session 31, founder 24 Nov 2026): the owner's own computer dials OUT to the server. A key is shown once and kept only as a hash; a job is a typed request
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
`,
  },
  {
    name: 'the briefing room (21 Nov 2026)',
    sql: `-- The briefing room (founder, 21 Nov 2026): when the owner calls a briefing each helper reads the goal and either has a question (asking) or is clear. One row per question; the newest row of a helper is where it stands.
CREATE TABLE IF NOT EXISTS briefing_items (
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
`,
  },
];

export async function migrate(db: Queryable & { exec?(sql: string): Promise<unknown> }): Promise<string[]> {
  for (const m of MIGRATIONS) await (db.exec ? db.exec(m.sql) : db.query(m.sql));
  return MIGRATIONS.map((m) => m.name);
}
