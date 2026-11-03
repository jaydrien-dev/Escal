import { createWorkflow } from '../approvals/approvals.ts';
import { totpNow } from '../accounts/crypto.ts';
import { checkOrderConfirmation } from '../extraction/confirmation.ts';
import { ingest } from '../ingestion/ingest.ts';
import { appDb, org } from '../tests/helpers.ts';
import { fixture, fixtureAssist, seedQuote, storage } from '../tests/fixtures.ts';
import { listen } from './server.ts';

// Local try-out only: an in-memory database with one synthetic order confirmation mismatch.
// No real data, nothing is sent anywhere. `npm run demo`, then open the address printed below.
const db = await appDb();
const { actor, secret } = await org(db, 'demo@example.test');
const st = storage();
await seedQuote(actor, 4.2, 4.2);
const wf = await createWorkflow(actor, 'Order confirmation check');
const doc = await ingest(actor, st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
await checkOrderConfirmation(actor, st, fixtureAssist(actor), doc.id, wf);

const server = await listen(db, st, Number(process.env.PORT ?? 3000));
const port = (server.address() as { port: number }).port;
console.log(`Open http://127.0.0.1:${port}\nEmail: demo@example.test\nPassword: correct horse battery`);
const code = () => console.log(`Authenticator code now: ${totpNow(secret)}`);
code();
setInterval(code, 30000).unref();
