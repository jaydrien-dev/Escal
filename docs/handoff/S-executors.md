# Executors, first round (17 Nov 2026)

Founder: supplier order first, then invoice, by email; use the E2B sandbox only if something needs more than email.

## Found already built
Supplier orders: prepared when a client is Confirmed, one card per supplier, emailed on "Do it" with sending on (status sent), otherwise the text is given to send by hand (status approved).

## Built now
The payment request is an invoice: subject "Invoice for your order", the filing code (PAY-yyyy-nnnn, kept so codes never change) is its number, itemised lines, total, no cost or margin. Filed under Invoices. No due date and no tax lines: terms are not stored and tax rules are not in the code, so none is invented. Still waits for "Do it"; not on autopilot.

## Not built
Sandbox ordering on a supplier portal: needs a decision (see the question to the founder). Outcome tracking after sending (supplier confirmed, delivered) beyond the person moving the stage.

Tested: tests/supply.test.ts (invoice number in the preview), filing, autopilot, clients.
