import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LANGS = ['en', 'ms', 'zh'] as const;
export type Lang = (typeof LANGS)[number];
export const LANG_NAMES: Record<Lang, string> = { en: 'English', ms: 'Bahasa Malaysia', zh: '中文' };
export const MARK = 'TODO-TRANSLATE: ';

export const strings = Object.fromEntries(
  LANGS.map((l) => [l, JSON.parse(readFileSync(join(import.meta.dirname, 'strings', `${l}.json`), 'utf8')) as Record<string, string>]),
) as Record<Lang, Record<string, string>>;

export const isLang = (x: unknown): x is Lang => (LANGS as readonly unknown[]).includes(x);

// Until a native speaker reviews ms and zh, the marker stays in the file and is not shown.
export function t(lang: Lang, key: string, vars: Record<string, string | number> = {}): string {
  const raw = strings[lang][key] ?? strings.en[key] ?? key;
  return raw.replace(MARK, '').replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}
