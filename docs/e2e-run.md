# One real end-to-end run (the next thing to prove)

Everything the platform thinks and prepares has been run live with a real model. What has NOT run once is the edge: a real mailbox in, a real mail server out, a real payment seen. Do this on a made-up business, with made-up clients, before anything else.

## What is needed from a person
- A spare mailbox the business will read (Gmail or Microsoft), connected in Settings > Connections (Google sign-in is configured in `.env`).
- A mail server login for sending (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` in `.env`), or the connected mailbox used to send (integrations/send.ts).
- A Stripe TEST key that is read only (`rk_test_...`) on the Money page, and the webhook signing secret if you want the instant wake-up.
- A second address you control to play the client.

## The run
1. Start the server: `npm start`. Settings > Connection status should show the mailbox, mail out and Stripe as connected (or says what is missing).
2. In Settings turn on "Sending to clients" and keep Autopilot on. Press "Allow routine messages". Set the lowest margin a quote may have. Leave the money limit at 0.
3. From the client address, email the business asking for a price on an item that is on its price list. Within a minute a client chat should open and the team should work it (a reply, a quote preview).
4. Press "Do it" on the reply, then on the quote. The client address must receive both. Check the quote carries no cost or margin.
5. Reply from the client address saying yes. The operator should note it on the move.
6. Mark the quote as an order, let the team prepare the payment request, press "Do it". Pay it in Stripe TEST mode with the invoice code in the payment. The client should be marked received by itself ("The payment service shows it").
7. Write down every step that did not happen on its own, and why. That list is the real to-do list.

Stop and ask before: a real client address, a live Stripe key, or sending to anyone who is not you.
