// What each outside channel accepts, so a post is checked by the platform before a person is asked (founder, 17 Nov 2026: Malaysia first; WhatsApp, Facebook and Instagram, Google).
// The limits are the channels' published ones as known on 17 Nov 2026 and must be checked again before launch (docs/before-launch.md). Nothing here sends or connects: it only says what fits.
// Hashtag and opt-in notes are shown to the person on the card, never hidden in the text.

export interface Channel {
  label: string;
  parts: Record<string, { max: number; min: number; each?: number }>; // text parts: count range and characters each
  note: string;
}

export const CHANNELS: Record<string, Channel> = {
  whatsapp_message: {
    label: 'WhatsApp message',
    parts: { body: { max: 1, min: 1, each: 1024 } },
    note: 'Only for people who agreed to hear from the business. A first message to someone new must use a template the channel has approved.',
  },
  facebook_post: { label: 'Facebook post', parts: { body: { max: 1, min: 1, each: 5000 } }, note: 'Short posts are read more. The limit shown is ours; the channel allows more.' },
  instagram_caption: { label: 'Instagram caption', parts: { body: { max: 1, min: 1, each: 2200 } }, note: 'At most 30 hashtags. A picture or video is needed too and is not made here.' },
  google_business_post: { label: 'Google business post', parts: { body: { max: 1, min: 1, each: 1500 } }, note: 'No phone numbers in the text, and no offers that are not true today.' },
  google_search_ad: {
    label: 'Google search ad',
    parts: { headlines: { min: 3, max: 15, each: 30 }, descriptions: { min: 2, max: 4, each: 90 } },
    note: 'No budget is set here: a person sets it in the ad account. Money for ads is never spent by a helper.',
  },
};
export const CHANNEL_KEYS = Object.keys(CHANNELS);

export interface PostParts { body?: string; headlines?: string[]; descriptions?: string[] }

// Returns what is wrong, in plain words; an empty list means it fits.
export function checkPost(channel: string, p: PostParts): string[] {
  const c = CHANNELS[channel];
  if (!c) return [`"${channel}" is not a channel I know. Use one of: ${CHANNEL_KEYS.join(', ')}.`];
  const bad: string[] = [];
  for (const [name, r] of Object.entries(c.parts)) {
    const raw = (p as Record<string, unknown>)[name];
    const items = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
    if (items.length < r.min) bad.push(`${c.label} needs ${r.min === 1 ? 'a' : `at least ${r.min}`} ${name === 'body' ? 'text' : name}.`);
    if (items.length > r.max) bad.push(`${c.label} takes at most ${r.max} ${name}.`);
    for (const t of items) if (r.each && t.length > r.each) bad.push(`A ${name === 'body' ? 'text' : name.replace(/s$/, '')} is ${t.length} characters; the limit is ${r.each}: "${t.slice(0, 40)}..."`);
  }
  if (channel === 'instagram_caption' && (p.body?.match(/#\w+/g) ?? []).length > 30) bad.push('An Instagram caption takes at most 30 hashtags.');
  return bad;
}
