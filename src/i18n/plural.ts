// plural.ts — ICU plural/select rule tables for de and en (CLDR-derived).
// German has a "few" cardinal category for 2..4; English has only one/other.
// Ordinal rules exist for German (1->erst, 2->zweit, 3->dritt, 4->viert, default ->te)
// and are a subset of English (1st/2nd/3rd, else nth).
import type { PluralCategory, PluralRulesConfig } from './types.js';
export type { PluralCategory };

const CARDINAL_DE = (n: number): PluralCategory => {
  const int = Math.trunc(n);
  const isOne = int === 1 && n === 1;
  // German "few" covers the exact integers 2, 3 and 4.
  if (int >= 2 && int <= 4 && n === int) return 'few';
  return isOne ? 'one' : 'other';
};

const CARDINAL_EN = (n: number): PluralCategory => {
  const int = Math.trunc(n);
  return int === 1 && n === 1 ? 'one' : 'other';
};

// Ordinal helpers (used by {=ordinal:n} / {n:ordinal:one,few,other}).
const ORDINAL_DE = (n: number): PluralCategory => {
  const int = Math.trunc(n);
  if (n !== int) return 'other';
  if (int === 1) return 'one';
  if (int === 3) return 'few'; // 3rd -> "dritte"
  if (int === 2 || int === 4) return 'other';
  return 'other';
};

const ORDINAL_EN = (n: number): PluralCategory => {
  const int = Math.trunc(n);
  if (n !== int) return 'other';
  if (int === 1 && int % 100 !== 11) return 'one';
  if (int === 2 && int % 100 !== 12) return 'two';
  if (int === 3 && int % 100 !== 13) return 'few';
  return 'other';
};

export const PLURAL_RULES: Record<string, PluralRulesConfig> = {
  de: { cardinal: CARDINAL_DE, ordinal: ORDINAL_DE },
  en: { cardinal: CARDINAL_EN, ordinal: ORDINAL_EN },
};

export function pluralCategory(locale: string, n: number, kind: 'cardinal' | 'ordinal' = 'cardinal'): PluralCategory {
  if (!Number.isFinite(n)) return 'other';
  const known = locale === 'pseudo' ? PLURAL_RULES.en : PLURAL_RULES[locale];
  if (known) {
    const fn = kind === 'ordinal' && known.ordinal ? known.ordinal : known.cardinal;
    return fn(n);
  }
  return new Intl.PluralRules(locale, { type: kind }).select(n);
}
