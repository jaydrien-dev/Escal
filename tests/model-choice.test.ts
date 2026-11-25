import { afterEach, expect, test } from 'vitest';
import { modelName, withModel } from '../agents/llm.ts';
import { modelChoices, modelIdFor, setModelChoice } from '../config/models.ts';
import { appDb, org } from './helpers.ts';

// A business may think with an assistant the host offers (MODEL_CHOICES); the choice never reaches another business's work and never invents a model.
afterEach(() => { delete process.env.MODEL_CHOICES; delete process.env.LLM_MODEL; });

test('the choices come only from the host, a business picks one, and the model in use follows it only inside that business', async () => {
  process.env.LLM_MODEL = 'host/default';
  expect(modelChoices()).toEqual({}); // nothing offered, nothing guessed
  const a = (await org(await appDb())).actor;
  await expect(setModelChoice(a, 'Claude')).rejects.toThrow(/not one this service offers/);
  process.env.MODEL_CHOICES = JSON.stringify({ Claude: 'vendor-a/model-1', Grok: 'vendor-b/model-2' });
  expect(await modelIdFor(a.dal)).toBeUndefined();
  await setModelChoice(a, 'Grok');
  expect(await modelIdFor(a.dal)).toBe('vendor-b/model-2');
  expect((await a.dal.find('audit_log', { action: 'settings.model_choice' })).length).toBe(1);
  expect(modelName()).toBe('host/default'); // outside the business's own work, the host's model
  expect(withModel(await modelIdFor(a.dal), () => modelName())).toBe('vendor-b/model-2');
  await setModelChoice(a, ''); // back to the host's
  expect(await modelIdFor(a.dal)).toBeUndefined();
  process.env.MODEL_CHOICES = '{}'; // a choice the host no longer offers is ignored
  await setModelChoice(a, '');
  expect(await modelIdFor(a.dal)).toBeUndefined();
});
