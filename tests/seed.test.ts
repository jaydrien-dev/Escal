import { expect, test } from 'vitest';
import { createOrganisation } from '../accounts/accounts.ts';
import { setFlag, isEnabled } from '../config/flags.ts';
import { createClient, setStages } from '../chat/clients.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { addLesson, applySeed, lessonProblem, makeSeed } from '../seed/seed.ts';
import { appDb, org } from './helpers.ts';

const ok = { tried: 'Chasing a late payment by a short friendly reminder', result: 'worked', advice: 'repeat' } as const;

test('a lesson with a figure, a name, an address or a link is refused', () => {
  for (const bad of ['Sent 20 reminders and got paid', 'Offered Acme a discount on a big order', 'Wrote to bob@x.test about it', 'Posted at https://x.test every day', 'Priced at $5 each', 'short']) expect(lessonProblem(bad)).toBeTruthy();
  expect(lessonProblem(ok.tried)).toBeNull();
  expect(lessonProblem('Offering a discount to a client who paid late', ['Late Client'])).toBeNull();
  expect(lessonProblem('Offering a discount to the late client again', ['Late Client'])).toBeTruthy();
});

test('a lesson repeating a client of this business is refused', async () => {
  const db = await appDb(), a = (await org(db)).actor;
  await createClient(a, 'Zeta Trading', { email: 'z@client.example.test' });
  await expect(addLesson(a, { ...ok, tried: 'A discount for zeta trading made no difference' })).rejects.toThrow(/name/);
});

test('a seed holds structure and lessons and no client, price, document or memory row; a new business starts from it', async () => {
  const db = await appDb(), from = (await org(db, 'a@x.test')).actor;
  await createOrganisation(from, { name: 'First', about: 'We keep shops supplied.' }).catch(() => 0); // already an organisation: fine
  await updateOrganisation(from, { settings: { mandate: 'Keep shops supplied.', workers: { research: 3 }, paused_all: true, secret_note: 'x' } });
  await setStages(from, ['New', 'Done']);
  await setFlag(from.dal, 'autopilot', true, 'test');
  await setFlag(from.dal, 'third_party_send', true, 'test');
  await createClient(from, 'Private Client Ltd', { email: 'p@client.example.test' });
  await addLesson(from, ok);
  const { json } = await makeSeed(from);
  expect(json).not.toMatch(/Private Client|p@client|paused_all|secret_note|third_party_send/);
  const seed = JSON.parse(json);
  expect(Object.keys(seed).sort()).toEqual(['lessons', 'made_on', 'structure', 'version']);
  expect(seed.lessons).toEqual([ok]);

  const to = (await org(db, 'b@x.test')).actor;
  expect(await applySeed(to, json)).toEqual({ lessons: 1, skipped: 0 });
  const o = (await getOrganisation(to))!;
  expect(o.settings).toMatchObject({ mandate: 'Keep shops supplied.', stages: ['New', 'Done'], workers: { research: 3 } });
  expect(o.settings).not.toHaveProperty('paused_all');
  expect(await isEnabled(to.dal, 'autopilot')).toBe(true);
  expect(await isEnabled(to.dal, 'third_party_send')).toBe(false);
  expect(await to.dal.find('counterparties')).toHaveLength(0);
  expect((await to.dal.find<{ origin: string }>('lessons'))[0].origin).toBe('seed');
  expect(await from.dal.find('lessons')).toHaveLength(1); // the other business is untouched
});

test('a seed file carrying a lesson with a name or figure has that lesson skipped; junk is refused', async () => {
  const db = await appDb(), a = (await org(db)).actor;
  const bad = JSON.stringify({ version: 1, structure: { settings: {}, flags: {}, goals: [] }, lessons: [ok, { ...ok, tried: 'Paid 500 to Acme for leads' }] });
  expect(await applySeed(a, bad)).toEqual({ lessons: 1, skipped: 1 });
  await expect(applySeed(a, 'nope')).rejects.toThrow(/not a seed/);
});

test('which standing checks are on or off goes in the seed; a check this platform does not have, or a non-boolean value, is ignored', async () => {
  (await import('../agents/standing.ts')).registerStandingLoops();
  const { registeredLoops } = await import('../agents/loops.ts');
  const [one, two] = registeredLoops().map((l) => l.id);
  const db = await appDb(), from = (await org(db, 'a@x.test')).actor;
  await updateOrganisation(from, { settings: { loops: { [one]: false, [two]: true } } });
  const { json } = await makeSeed(from);
  expect(JSON.parse(json).structure.settings.loops).toEqual({ [one]: false, [two]: true });
  const to = (await org(db, 'b@x.test')).actor;
  const dirty = JSON.parse(json);
  dirty.structure.settings.loops = { ...dirty.structure.settings.loops, not_a_check: true, [registeredLoops()[2].id]: 'yes' };
  await applySeed(to, JSON.stringify(dirty));
  expect(((await getOrganisation(to))!.settings as { loops: Record<string, boolean> }).loops).toEqual({ [one]: false, [two]: true });
});
