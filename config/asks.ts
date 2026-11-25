import type { TenantDal } from '../tenancy/dal.ts';

// How much the platform may ask a person (the laziness rule, spec 7.7).
// - MAX_ASKS_PER_DAY: founder, 6 Nov 2026. At most this many questions land in the Inbox of the organisation's admins in a UTC day.
//   Anything over waits for tomorrow, so no one is buried.
// - The other two are placeholders to tune with real use (open decisions in master.md): a difference between the workflow and what
//   people did is only worth a question once it repeats, and "done by hand" is silent until there is a pattern worth offering to take over.
export const MAX_ASKS_PER_DAY = 3;
export const DIFFERENCE_ASK_AFTER = 2;
export const BY_HAND_OFFER_AFTER = 5;
export const ASK_KINDS = ['step_question', 'shadow_difference', 'done_by_hand', 'job_question'];

// Room for one more question today? Counted from the Inbox itself, so it needs no counter of its own.
export async function mayAsk(dal: TenantDal, now = new Date()): Promise<boolean> {
  const today = now.toISOString().slice(0, 10);
  const asked = (await dal.find<{ kind: string; created_at: Date | string }>('inbox_items'))
    .filter((i) => ASK_KINDS.includes(i.kind) && new Date(i.created_at).toISOString().slice(0, 10) === today).length;
  return asked < MAX_ASKS_PER_DAY;
}

// The first draft of a workflow appears by itself once this many incoming messages have been read (a placeholder to tune,
// open decision in master.md), and is tried again no sooner than every AUTO_DRAFT_RETRY_HOURS if it did not come out.
export const AUTO_DRAFT_AFTER_MESSAGES = 10;
export const AUTO_DRAFT_RETRY_HOURS = 24;

// How far back a newly connected mailbox is read, per folder (founder, 6 Nov 2026: 200 messages). It is what lets the first draft of the
// first workflow draft appear within minutes of connecting instead of after days of new mail.
export const FIRST_PULL_MESSAGES = 200;

// Overdue tasks (Session 13D): the owner is reminded once; the admin once, this long after (a placeholder, open decision in master.md).
export const REMIND_ADMIN_AFTER_HOURS = 24;

// The page reader (Session 13E). Placeholders to tune with real use (open decisions in master.md): the shortest gap between two reads of
// one site, the largest page it will take, and how many redirects it will follow.
export const WEB_MIN_INTERVAL_MS = 2000;
export const WEB_MAX_BYTES = 1_000_000;
export const WEB_MAX_HOPS = 3;

// The daily digest (Session 13F). Placeholders, open decisions in master.md: the earliest hour (UTC) it goes out, and how long a one-tap link lasts.
// 1 o'clock UTC is 9 in the morning in Malaysia.
export const DIGEST_HOUR_UTC = 1;
export const LINK_EXPIRY_HOURS = 48;

// A run beside the people that no human action ever matched is called "none seen" after this long (a placeholder, open decision in
// master.md). An admin can set another value; without one this applies, so nothing waits for ever.
export const NONE_SEEN_AFTER_HOURS = 48;

// A plan drawn from evidence is shown only if at least this share of its steps rests on something the business actually did (a placeholder,
// open decision in master.md). Below it the platform says there is not enough yet instead of showing generic steps.
export const MIN_EVIDENCE_COVERAGE = 0.5;
// Half is only the floor (founder, 6 Nov 2026: more is better wherever possible). Under this share the Builder is asked once to drop or
// justify the steps that rest on nothing, and the better of the two drafts is used. Every step that still rests on nothing is shown Unconfirmed.
export const TARGET_EVIDENCE_COVERAGE = 0.8;
// The most model calls automatic work (new mail starting workflows, and shadow runs) may make in one UTC day, until an admin sets another
// number (a placeholder, open decision in master.md). When it is reached, automatic work pauses until tomorrow and says so; mail is still read.
// Founder, 20 Nov 2026: no cap for now. 0 means no limit; an admin can set a number in Settings.
export const DAILY_AUTOMATIC_MODEL_CALLS = 0;

// The owner view (Session 13I). How many finished clients before a time figure is shown (placeholder), and how old an open client is called old.
export const MIN_CLOSED_FOR_FIGURES = 10;
export const OLD_AFTER_DAYS = 5; // founder, 10 Nov 2026: old is about a business week

// Workplace files and calendar (Session 13B). Starting values chosen by the founder's delegation (10 Nov 2026: "set them with your recommended
// settings, tweaking can be done later"). All are easy to change here.
// WORKPLACE_SYNC_SECONDS: how often selected files and calendars are read when nobody presses "Sync now" (0 = only by hand).
// WORKPLACE_MAX_FILE_BYTES: the largest file taken in; a larger one is skipped and said so.
// WORKPLACE_LOOKBACK_DAYS: how far back a calendar is read on the first sync (events from then to CALENDAR_WINDOW_DAYS ahead).
// WORKPLACE_CURSOR_KEEP_DAYS: how long a sync cursor is trusted before the whole selection is read again (versions stop repeats).
export const WORKPLACE_SYNC_SECONDS = 900; // every 15 minutes
export const WORKPLACE_MAX_FILE_BYTES = 10_000_000;
export const WORKPLACE_LOOKBACK_DAYS = 7;
export const CALENDAR_WINDOW_DAYS = 30;
export const WORKPLACE_CURSOR_KEEP_DAYS = 30;

// A price on record older than this is flagged as possibly stale (founder, 10 Nov 2026: about 3 months).
export const PRICE_STALE_DAYS = 90;

// Quiet quotes (founder-delegated starting values, 10 Nov 2026; easy to change): an approved quote with no word from the client for this many
// business days (Monday to Friday) gets a drafted follow-up for one tap, and at most this many follow-ups are drafted per quote.
export const QUIET_QUOTE_BUSINESS_DAYS = 3;
export const MAX_NUDGES_PER_QUOTE = 2;

// Learning from what people do (founder-delegated starting values, 10 Nov 2026; easy to change): corrections are read from the last
// LESSON_WINDOW_DAYS days, helpers are shown at most MAX_LESSONS_SHOWN of them, and the same kind of change made this many times becomes one
// memory proposal for a person to confirm.
export const LESSON_WINDOW_DAYS = 60;
export const MAX_LESSONS_SHOWN = 8;
export const REPEAT_EDITS_BEFORE_PROPOSING = 2;

// A working memory for the helpers (founder, 10 Nov 2026), like a context window: how many tokens a chat or a job may hold before the older part is
// compacted into a summary, when that happens by itself, and how many of the newest messages are always kept as they are. The window is a choice about
// cost and focus, not the model's own limit (the model accepts far more). Starting values, easy to change.
export const CONTEXT_WINDOW_TOKENS = 60_000;
export const AUTOCOMPACT_AT = 0.8;
export const KEEP_RECENT_MESSAGES = 6;

// The Secretary's calendar (founder to confirm, 11 Nov 2026): times are shifted by one fixed offset from UTC and one working day applies to everyone.
// Placeholders: 8 hours is Malaysia and Singapore; a per-organisation time zone and working hours are an open decision.
export const UTC_OFFSET_HOURS = 8;
export const WORKDAY_START_HOUR = 9;
export const WORKDAY_END_HOUR = 18;

// Which sign-in options are offered (founder, 11 Nov 2026: Microsoft is a future addition). Microsoft 365 is built and tested, and switched off here: no
// button, and its sign-in routes refuse. Add 'microsoft' to turn it back on (its app registration steps are in docs/INTEGRATIONS.md, "Future additions").
export const SIGN_IN_PROVIDERS: readonly string[] = ['google'];

// The helpers' recurring checks (12 Nov 2026). At most this many new alerts from one check in one pass (a broken check cannot flood the Inbox), and how long "remind me" hides one. Placeholders.
export const MAX_NEW_ALERTS_PER_RUN = 10;
export const SNOOZE_DAYS = 3;
// A check that fails this many times in a row stops and asks a person (Loop Engineering rule 4: nothing is tried a third time). Placeholder.
export const STOP_AFTER_FAILURES = 2;
// Standing checks of the helpers (12 Nov 2026), all placeholders to tune with real use: business days with no reply to a client's email before it is flagged,
// business days a live client may sit with no message at all, days before a price ends that it is flagged, and how far back a failed helper job is flagged.
export const UNANSWERED_AFTER_BUSINESS_DAYS = 2;
export const QUIET_CLIENT_BUSINESS_DAYS = 5;
export const PRICE_ENDS_WITHIN_DAYS = 7;
export const FAILED_JOB_FLAG_DAYS = 3;
// How many learned rules a helper reads at the start of a job or chat answer (Loop Engineering rule 5), and how long a job may run before a restart is assumed. Placeholders.
export const MAX_LESSONS_IN_PROMPT = 5;
export const STALE_JOB_MINUTES = 5; // a running job beats every 30 seconds (session 26)
export const MAX_FAILURE_STREAK = 4;
// The order-to-cash chain (13 Nov 2026), placeholders: days after a payment request before a reminder is prepared, and how many reminders at most.
export const PAYMENT_REMIND_AFTER_DAYS = 14;
export const MAX_PAYMENT_REMINDERS = 2;

// Reorder alerts (13 Nov 2026), placeholders to tune with real use: how many approved quotes a client needs before "usually reorders every N days" is said (a pattern needs history),
// and how far past their usual gap, as a multiple of it, a client is still flagged (further than that they have probably moved on, and the quiet-client check covers them).
export const REORDER_MIN_ORDERS = 3;
export const REORDER_STOP_AFTER_GAPS = 3;

// Chasing and repeating (14 Nov 2026), placeholders to tune with real use. A supplier order with no answer is chased after this many business days, at most this many times;
// a client who has ordered regularly (REORDER_MIN_ORDERS or more times) and been silent this many business days gets a friendly check-in, at most one per CHECKIN_REPEAT_DAYS.
// At most MAX_CHASES_PER_RUN previews are prepared in one pass, so a first run cannot bury the plan. Something ending within RENEW_WITHIN_DAYS gets a renewal note.
export const SUPPLIER_CHASE_BUSINESS_DAYS = 3;
export const MAX_SUPPLIER_CHASES = 2;
export const REGULAR_QUIET_BUSINESS_DAYS = 15;
export const CHECKIN_REPEAT_DAYS = 60;
export const MAX_CHASES_PER_RUN = 10;
export const RENEW_WITHIN_DAYS = 30;
// The operator (16 Nov 2026): once an hour it decides the next few jobs for the helpers and starts them. Placeholders.
export const OPERATOR_EVERY_MINUTES = 60;
export const OPERATOR_MAX_JOBS = 3;
export const OPERATOR_FIRST_CUSTOMERS_EVERY_DAYS = 7; // a running business with no client gets one Marketing job this often (prepares a post and outreach; nothing is posted without Do it)
export const OPERATOR_RETRY_ONCE_DAYS = 2;
export const MOVE_WINDOW_DAYS = 7; // Session 23: how long a move may wait for a person's word before it is shown as unknown
export const CASE_FRESH_HOURS = 24; // a client added by hand gets its first case within a day of being added; older chats wait for new mail
export const MAX_CASES_PER_RUN = 3; // new client mail the team starts on in one pass
// Trust-earned sending (16 Nov 2026), placeholders until the founder sets them. Only these routine kinds can ever earn it; money, commitments and identity never do.
export const AUTOPILOT_KINDS = ['confirmation', 'reminder', 'followup', 'checkin', 'update', 'supplier_chase', 'meeting'] as const;
// Plain record cards (no money, commitment or identity) that may also earn trust, keyed by card kind (Session 25). They change an internal record only and need no sending switch.
export const AUTOPILOT_STEPS = ['file_document', 'triage'] as const;
export const AUTOPILOT_MIN_SEEN = 5;
export const AUTOPILOT_MIN_RATE = 0.95;
export const AUTOPILOT_DELAY_MINUTES = 10;
export const AUTOPILOT_MAX_PER_RUN = 10;
export const AUTOPILOT_MAX_PER_DAY = 20; // per kind, a placeholder limit; over it, items wait for a person

// Founder, 24 Nov 2026 (the self-running audit): written replies and posts may go by themselves once the owner has allowed them (never by earned trust alone), with a daily cap and a longer hold
// (the undo window: the owner can still say "Not this" until it goes). A kind the owner keeps rejecting or editing stops by itself. A routine message nobody answered for AUTOPILOT_SILENCE_HOURS goes
// (the owner can switch that off in Settings); money kinds, replies and posts never go by silence.
export const AUTOPILOT_LONG_KINDS = ['reply', 'post'] as const;
export const AUTOPILOT_HOLD_LONG_MINUTES = 30;
export const AUTOPILOT_MAX_LONG_PER_DAY = 10;
export const AUTOPILOT_SILENCE_HOURS = 24;
export const AUTOPILOT_UNSTEADY_WINDOW = 4; // of a kind's last decisions...
export const AUTOPILOT_UNSTEADY_BAD = 2;    // ...this many rejected or edited stops it until people approve it cleanly again
// A cap on the helpers' computer in time rather than model calls (14 Nov 2026): a job can use little model and a lot of machine. Placeholder; an admin changes it in Settings.
export const DAILY_COMPUTER_MINUTES = 0; // 0 = no limit (founder, 20 Nov 2026); // raised from 60 while the founder tests (15 Nov 2026); an admin can change it in Settings

// The helpers' numbered workers (founder, 14 Nov 2026): each helper can have several workers (Research 1, Research 2, ...), each doing one job at a time, so a helper can work
// on that many jobs side by side. An admin sets how many per helper in the Helpers tab. Across all helpers at most MAX_PARALLEL_JOBS run at once, so cost and load stay bounded;
// the daily model-call ceiling still applies on top.
export const DEFAULT_WORKERS = 2;
export const MAX_WORKERS = 5;
export const MAX_PARALLEL_JOBS = 8;
export const DEADLINE_WARN_DAYS = 7; // a deadline is raised in the Inbox this many days before it is due (placeholder), and urgent within DEADLINE_URGENT_DAYS
export const DEADLINE_URGENT_DAYS = 2;
export const DEADLINES_IN_EMAIL = 6; // at most this many deadlines in one person's daily email (placeholder)
export const STALE_EXPIRE_DAYS = 7; // an escalated card nobody answers becomes "not done" after this many days (placeholder; never "done")
export const POST_UNCONFIRMED_AFTER_DAYS = 2; // an approved post that a person was to put up, with no word on how it went (placeholder)
export const MIN_OWNER_FACTS = 4; // in ideation, no idea goes into the plan until this many things the person said are on record about them (placeholder)

// Session 26 (placeholders to tune): a helper job that fails because of the server or the model (not because it decided to stop) is tried again up to this many times in all,
// waiting RETRY_BACKOFF_MINUTES[n-1] minutes before try n+1; after the last it sits in the dead-letter list and the platform team is told. One business starts at most
// PER_BUSINESS_JOBS jobs per pass, so a big backlog in one business cannot keep another's jobs waiting.
export const MAX_JOB_ATTEMPTS = 3;
export const RETRY_BACKOFF_MINUTES = [1, 5];
export const PER_BUSINESS_JOBS = 3;

// Session 27: the least a model must score, when Jev is sure, on every labelled suite before MODEL_GATE=1 lets the helpers work on their own with it. PLACEHOLDER: the bar is the founder's to set.
export const MODEL_GATE_MIN_SURE = 0.9;

// The operator's own habits (Session 30). Placeholders, said so: how long a sent quote waits before a call is proposed, how often per client, and how many it starts a pass.
export const OPERATOR_QUOTE_QUIET_DAYS = 3;
export const OPERATOR_MEETING_EVERY_DAYS = 14;
export const OPERATOR_MEETING_MAX = 2;
