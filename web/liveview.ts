import type { WebSocket } from 'ws';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { handBack, joinLive, liveInput, takeOver } from '../portals/screens.ts';

// One person's live connection to a helper's screen (founder, 16 Nov 2026). Pictures come down as binary messages; what goes up is text: "takeover" (clicking the screen does it at once, there is no question
// first), "handback", and the mouse, wheel and keys (portals/screens.ts decides whether they count). The page was signed in by its cookie before this was opened (web/server.ts), so this is the same
// person with the same rights as for any page.
export async function serveLive(a: Actor, runId: string, ws: WebSocket): Promise<void> {
  let leave: (() => void) | null = null;
  try {
    leave = await joinLive(a, runId, {
      send: (jpeg) => { if (ws.readyState === 1) ws.send(jpeg, { binary: true }); },
      busy: () => ws.bufferedAmount > 400_000, // a slow connection misses pictures instead of falling behind
      close: () => { try { ws.close(1000, 'ended'); } catch { /* closed already */ } },
    });
  } catch (e) { ws.close(4004, e instanceof AccountError ? e.message.slice(0, 100) : 'gone'); return; }
  ws.on('close', () => leave?.());
  ws.on('error', () => undefined);
  let chain: Promise<void> = Promise.resolve(); // one thing after another: a click that takes over, then the click itself
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m: { t?: string }; try { m = JSON.parse(String(data)) as { t?: string }; } catch { return; }
    chain = chain.then(async () => {
      try { if (m.t === 'takeover') await takeOver(a, runId); else if (m.t === 'handback') await handBack(a, runId); else liveInput(a, runId, m); }
      catch (e) { if (e instanceof AccountError && ws.readyState === 1) ws.send(JSON.stringify({ t: 'error', m: e.message })); }
    });
  });
}
