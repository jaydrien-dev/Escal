import { expect, test } from 'vitest';
import { AGENT_NAME, AGENTS, CAPABILITIES, isAgent } from '../agents/capabilities.ts';
import { setAgentPaused, gate, pausedAgents } from '../agents/core.ts';
import { appDb, org } from './helpers.ts';

// The six helpers (the Builder and the Observer are gone) and what each is best at.
test('there are six helpers, every one has a name and a description, and nobody else can be named', () => {
  expect([...AGENTS]).toEqual(['sales', 'admin', 'secretary', 'marketing', 'research', 'accounting']);
  for (const g of AGENTS) { expect(AGENT_NAME[g]).toMatch(/agent$/); expect(CAPABILITIES[g].does.length).toBeGreaterThan(20); }
  expect(isAgent('builder')).toBe(false);
  expect(isAgent('observer')).toBe(false);
  expect(isAgent('research')).toBe(true);
});

test('pausing works for each of the six helpers, and there is no builder or observer to pause', async () => {
  const s = await org(await appDb());
  for (const g of AGENTS) {
    await setAgentPaused(s.actor, g, true);
    await expect(gate(s.actor, g)).rejects.toThrow(/paused/);
    await setAgentPaused(s.actor, g, false);
    await gate(s.actor, g);
  }
  expect(await pausedAgents(s.actor)).toEqual([]);
  await expect(setAgentPaused(s.actor, 'builder' as never, true)).rejects.toThrow(/unknown agent/);
});
