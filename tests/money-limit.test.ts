import { afterEach, expect, test } from 'vitest';
import { startTask } from '../agents/team.ts';
import { mayRunAutomatically, mayUseComputer, setMoneyLimit, spendToday } from '../config/usage.ts';
import { appDb, org } from './helpers.ts';

// A limit in MONEY on the day's automatic work. The rates are the host's to set (never guessed): with none, the amount is unknown and a limit cannot be set.
afterEach(() => { for (const k of ['COST_PER_MODEL_CALL', 'COST_PER_COMPUTER_MINUTE', 'COST_CURRENCY']) delete process.env[k]; });

test('no rates: the spend in money is unknown and a limit is refused; with rates the day is priced and the limit stops automatic work', async () => {
  const a = (await org(await appDb())).actor;
  expect(await spendToday(a.dal)).toEqual({ amount: null, currency: null });
  await expect(setMoneyLimit(a, 5)).rejects.toThrow(/COST_PER_MODEL_CALL/);
  await setMoneyLimit(a, 0); // no limit is always allowed
  process.env.COST_PER_MODEL_CALL = '0.02'; process.env.COST_PER_COMPUTER_MINUTE = '0.1'; process.env.COST_CURRENCY = 'USD';
  await setMoneyLimit(a, 1); // one dollar a day
  expect(await mayRunAutomatically(a.dal)).toBe(true);
  const id = await startTask(a, 'research', 'a job');
  await a.dal.update('agent_tasks', { model_calls: 60 }, { id }); // 60 calls x 0.02 = 1.20
  expect(await spendToday(a.dal)).toEqual({ amount: 1.2, currency: 'USD' });
  expect(await mayRunAutomatically(a.dal)).toBe(false);
  expect(await mayUseComputer(a.dal)).toBe(false);
  expect(await mayRunAutomatically(a.dal)).toBe(false);
  expect((await a.dal.find('audit_log', { action: 'usage.money_limit_reached' })).length).toBe(1); // said once a day
  await setMoneyLimit(a, 0);
  expect(await mayRunAutomatically(a.dal)).toBe(true);
});
