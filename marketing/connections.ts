import { baseUrl, netFetch, type FetchOpts } from '../integrations/net.ts';

// The keys each channel needs (founder, 17 Nov 2026: "leave placeholders for API keys"). They are read from the environment of the host, listed in .env.example with empty values, and never stored per
// business or shown. A channel with all its keys set and an adapter below can post after "Do it" (with sending on); every other case ends with "a person posts it", said plainly on the card.
// NOT tested against the live services: no account or key exists yet. The Facebook adapter is tested against a stand-in only (tests/marketing-publish.test.ts).
type Env = Record<string, string | undefined>;
export const KEYS: Record<string, { service: string; env: string[]; adapter: boolean; why: string }> = {
  facebook_post: { service: 'meta', env: ['META_PAGE_ID', 'META_PAGE_ACCESS_TOKEN'], adapter: true, why: '' },
  instagram_caption: { service: 'meta', env: ['META_INSTAGRAM_ACCOUNT_ID', 'META_PAGE_ACCESS_TOKEN'], adapter: false, why: 'an Instagram post needs a picture or video, which is not made here' },
  whatsapp_message: { service: 'whatsapp_business', env: ['WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_ACCESS_TOKEN'], adapter: false, why: 'a message needs a list of people who agreed to hear from the business, which is not built yet' },
  google_business_post: { service: 'google_marketing', env: ['GOOGLE_BUSINESS_ACCOUNT_ID', 'GOOGLE_BUSINESS_LOCATION_ID', 'GOOGLE_MARKETING_ACCESS_TOKEN'], adapter: false, why: 'posting to Google is not built yet' },
  google_search_ad: { service: 'google_marketing', env: ['GOOGLE_ADS_DEVELOPER_TOKEN', 'GOOGLE_ADS_CUSTOMER_ID', 'GOOGLE_MARKETING_ACCESS_TOKEN'], adapter: false, why: 'an ad spends money, so it is only ever set up by a person in the ad account' },
};
const has = (v: string | undefined) => !!v?.trim();
export const keysSet = (channel: string, env: Env = process.env) => !!KEYS[channel] && KEYS[channel].env.every((k) => has(env[k]));
export const missingKeys = (channel: string, env: Env = process.env) => (KEYS[channel]?.env ?? []).filter((k) => !has(env[k]));

export type Outcome = { done: true; id: string } | { done: false; reason: string };
// Posts to the business's Facebook page. The token travels in the request body to graph.facebook.com only; an error names the host and status, never the token (netFetch).
export async function publish(channel: string, text: { body?: string }, env: Env = process.env, net: FetchOpts = {}): Promise<Outcome> {
  const k = KEYS[channel];
  if (!k) return { done: false, reason: 'This is not a channel I know.' };
  if (!keysSet(channel, env)) return { done: false, reason: `No connection yet: the host has not set ${missingKeys(channel, env).join(', ')}.` };
  if (!k.adapter) return { done: false, reason: `Not posted by the platform: ${k.why}.` };
  if (!text.body) return { done: false, reason: 'There is no text to post.' };
  const res = await netFetch(`${baseUrl('META_GRAPH_URL', 'https://graph.facebook.com/v21.0', env)}/${encodeURIComponent(env.META_PAGE_ID!)}/feed`,
    { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ message: text.body, access_token: env.META_PAGE_ACCESS_TOKEN! }) }, { env, ...net });
  const j = (await res.json().catch(() => ({}))) as { id?: string };
  return res.ok && j.id ? { done: true, id: j.id } : { done: false, reason: `Facebook did not take the post (it answered ${res.status}).` };
}

/** A read-only check that the page and its key work (it posts nothing): asks Facebook for the page's name. For the Connection status and for a first live try before any post. */
export async function checkFacebook(env: Env = process.env, net: FetchOpts = {}): Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
  if (!keysSet('facebook_post', env)) return { ok: false, reason: `No connection yet: the host has not set ${missingKeys('facebook_post', env).join(', ')}.` };
  const res = await netFetch(`${baseUrl('META_GRAPH_URL', 'https://graph.facebook.com/v21.0', env)}/${encodeURIComponent(env.META_PAGE_ID!)}?fields=name`, { headers: { authorization: `Bearer ${env.META_PAGE_ACCESS_TOKEN!}` } }, { env, ...net });
  const j = (await res.json().catch(() => ({}))) as { name?: string };
  return res.ok && j.name ? { ok: true, name: j.name } : { ok: false, reason: `Facebook did not accept the page and key (it answered ${res.status}).` };
}
