import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Ledger design tokens are the only place a colour value lives (CLAUDE.md). Everything else
// reads them as CSS variables.
export interface Tokens {
  color: { tokens: { name: string; value: string }[] };
  type: { families: Record<string, string>; groups: { styles: { name: string; fontSize: string; lineHeight: string; fontWeight: number; letterSpacing?: string }[] }[] };
  shadow: { tokens: { name: string; value: string }[] };
  spacing: { tokens: { name: string; value: string }[] };
  radius: { tokens: { name: string; value: string }[] };
}

export const tokens: Tokens = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'design', 'tokens.json'), 'utf8'));

export const colour = (name: string) => tokens.color.tokens.find((c) => c.name === name)?.value ?? '';

// px to rem, so text follows the reader's text size (WCAG 1.4.4, 200%).
const rem = (px: string) => `${parseFloat(px) / 16}rem`;

export function cssVariables(t: Tokens = tokens): string {
  const v: string[] = [];
  for (const c of t.color.tokens) v.push(`--${c.name}:${c.value}`);
  for (const s of [...t.shadow.tokens, ...t.spacing.tokens, ...t.radius.tokens]) v.push(`--${s.name}:${/px$/.test(s.value) ? rem(s.value) : s.value}`);
  v.push(`--font-sans:${t.type.families.sans}`);
  for (const g of t.type.groups) for (const s of g.styles) {
    v.push(`--${s.name}-size:${rem(s.fontSize)}`, `--${s.name}-line:${rem(s.lineHeight)}`, `--${s.name}-weight:${s.fontWeight}`);
  }
  // Not approved yet (CLAUDE.md): placeholders, aliased to approved tokens. Always shown with words, never colour alone.
  v.push('--token-warning-TODO:var(--ink)', '--token-status-neutral-TODO:var(--muted)');
  return `:root{${v.join(';')}}`;
}
