import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Which assistant a business thinks with (founder, 24 Nov 2026: "link each organisation to a certain claude / chatgpt / grok bot"). Still OpenRouter only: the host lists the
// choices in MODEL_CHOICES as JSON, name to OpenRouter model id, for example {"Claude":"...","ChatGPT":"...","Grok":"..."}. Nothing is guessed here: no list, no choice shown, and the
// host's LLM_MODEL is used. A business with no choice, or one the host no longer lists, uses LLM_MODEL. Jev's typed decisions are unchanged.
export function modelChoices(): Record<string, string> {
  try {
    const o = JSON.parse(process.env.MODEL_CHOICES ?? '{}') as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).filter(([k, v]) => k.trim() && typeof v === 'string' && v.trim()).map(([k, v]) => [k.trim().slice(0, 40), (v as string).trim()]));
  } catch { return {}; }
}

export const chosenModel = async (a: Actor): Promise<string | null> => ((await getOrganisation(a))?.settings as { model_choice?: string } | undefined)?.model_choice ?? null;

/** The model id this business chose, or undefined (the host's model). Reads the business's own settings row; never throws. */
export async function modelIdFor(dal: TenantDal): Promise<string | undefined> {
  try { return modelChoices()[(await dal.find<{ settings: { model_choice?: string } | null }>('organisations'))[0]?.settings?.model_choice ?? '']; } catch { return undefined; }
}

/** Admin only, audited. An empty choice goes back to the host's model. */
export async function setModelChoice(a: Actor, name: string): Promise<void> {
  await requireAdmin(a);
  const pick = name.trim();
  if (pick && !modelChoices()[pick]) throw new AccountError('That assistant is not one this service offers.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, model_choice: pick || null } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'settings.model_choice', entity: 'organisation', after: { choice: pick || null } });
}
