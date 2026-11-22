// The registry of everything a "Do it" can do (Session 22). One line per card kind (`approvals.step`): what the person sees, who decides,
// what carries it out, which audit entries record the result, and whether it can be undone. It describes; it does not run anything.
// tests/actions.test.ts fails if a card kind exists in the code and not here, or if a result named here is never written anywhere.
export type Risk = 'money' | 'commitment' | 'identity' | 'none';
export interface ActionType {
  label: string;
  preview: string;
  risk: Risk;
  // 'person' always waits for "Do it"; 'routine' may go by itself under autopilot (only messages of a routine kind, chat/autopilot.ts).
  rule: 'person' | 'routine';
  // 'email' = sent from the business mailbox when sending is on, else the person sends it; 'platform' = changes a record here; 'none' = the decision itself is the result.
  executor: 'email' | 'platform' | 'none';
  // Audit entries the platform writes when it has really done it. The decision itself (`approval.approved`) is always recorded as well.
  result: string[];
  // How a person takes it back, or null when nothing can (a sent email cannot be recalled).
  undo: string | null;
}

export const ACTIONS: Record<string, ActionType> = {
  quote_review: { label: 'A quote to a client', preview: 'The lines, the total and the margin against the threshold', risk: 'money', rule: 'person', executor: 'email', result: ['quote.approved', 'client.message_sent', 'client.message_send_failed'], undo: null },
  message_review: { label: 'A message to a client or supplier (confirmation, invoice, reminder, order)', preview: 'The exact text', risk: 'commitment', rule: 'routine', executor: 'email', result: ['client.message_sent', 'client.message_send_failed'], undo: null },
  reply_review: { label: 'A written reply to a client', preview: 'The exact text, with the checks the platform made', risk: 'commitment', rule: 'person', executor: 'email', result: ['client.message_sent', 'client.message_send_failed'], undo: null },
  price_book_update: { label: 'A price list change', preview: 'Old and new price with the source document', risk: 'money', rule: 'person', executor: 'platform', result: ['price.book_updated'], undo: 'A newer price supersedes it; the old one is kept' },
  client_import: { label: 'A list of clients to add', preview: 'The rows to be added', risk: 'identity', rule: 'person', executor: 'platform', result: ['client.imported', 'client.import_done'], undo: null },
  confirmation_compare: { label: 'A supplier confirmation that differs from the order', preview: 'Order and confirmation side by side', risk: 'commitment', rule: 'person', executor: 'none', result: [], undo: null },
  file_document: { label: 'Where to file a document', preview: 'The folder chosen', risk: 'none', rule: 'routine', executor: 'none', result: [], undo: null },
  triage: { label: 'What a client message is about', preview: 'The category asked for', risk: 'none', rule: 'routine', executor: 'none', result: [], undo: null },
  post_draft: { label: 'A post for a channel', preview: 'The post and where it goes', risk: 'commitment', rule: 'person', executor: 'platform', result: ['post.published', 'post.for_a_person'], undo: null },
  direction_change: { label: 'A change of direction for the business plan', preview: 'The part, before and after', risk: 'commitment', rule: 'person', executor: 'platform', result: ['plan.changed', 'plan.change_not_applied'], undo: 'A new plan version; earlier versions are kept' },
  strategy_recommendation: { label: 'A recommendation from the Admin', preview: 'The proposal and its sources', risk: 'none', rule: 'person', executor: 'none', result: [], undo: null },
  node_edit: { label: 'A change to the business diagram', preview: 'The node before and after', risk: 'none', rule: 'person', executor: 'none', result: [], undo: null },
  payment_received: { label: 'A payment seen in the payment service that matches a client quote', preview: 'The amount, the date and the quote it equals', risk: 'money', rule: 'person', executor: 'platform', result: ['payment.marked'], undo: null },
  briefing: { label: 'A briefing for the team', preview: 'The goal, the facts and what the team may do by itself', risk: 'commitment', rule: 'person', executor: 'none', result: ['briefing.answered'], undo: null },
  export: { label: 'Sending business data out, or adding an event to the calendar', preview: 'What leaves and where to', risk: 'identity', rule: 'person', executor: 'platform', result: ['connection.export_sent', 'workplace.write_sent', 'workplace.write_failed'], undo: null },
};

export const actionFor = (step: string): ActionType | undefined => ACTIONS[step];
