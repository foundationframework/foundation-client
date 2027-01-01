// types.ts — i18n runtime type contract (SSR-safe, dependency-light, side-effect-free).
// Runtime locales include the Platform-supported set; `pseudo` remains test-only.
import type { Locale as SupportedLocale, CatalogueLocale } from '@ottili/foundation-contracts/locale';

export type Locale = SupportedLocale;
export type RuntimeLocale = Locale | 'pseudo';

export interface I18nCatalog {
  locale: CatalogueLocale;
  messages: Record<string, string>;
  plural?: PluralRulesConfig;
}

// Plural rules per CLDR for the supported locales. `one`/`few` are German-specific
// (few = 2..4 in German, does not exist in English). Keys are ICU plural categories.
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

export interface PluralRulesConfig {
  cardinal: (n: number) => PluralCategory;
  ordinal: ((n: number) => PluralCategory) | null;
}

export interface FormatOptions {
  count?: number;
  values?: Record<string, unknown>;
  locale?: RuntimeLocale;
}

export type IcuArm =
  | { kind: 'literal'; text: string }
  | { kind: 'plural' | 'ordinal'; arg: string; arms: Record<PluralCategory, string> }
  | { kind: 'select'; arg: string; arms: Record<string, string> };

export interface TranslateFn {
  (key: string, options?: FormatOptions): string;
}

export interface I18nOptions {
  readonly locale?: RuntimeLocale;
  readonly timezone?: string;
  readonly currency?: string;
  readonly onMissing?: (key: string, locale: RuntimeLocale) => void;
  readonly detectMissing?: boolean;
}

export interface I18nRuntime {
  locale: RuntimeLocale;
  t: TranslateFn;
  formatNumber: (n: number, opts?: Intl.NumberFormatOptions) => string;
  formatCurrency: (n: number, currency?: string) => string;
  formatDateTime: (d: Date | number, opts?: Intl.DateTimeFormatOptions) => string;
  formatRelativeTime: (d: Date | number, opts?: Intl.RelativeTimeFormatOptions) => string;
  formatList: (items: string[], opts?: Intl.ListFormatOptions) => string;
  formatUnit: (n: number, unit: string, opts?: Intl.NumberFormatOptions) => string;
  detectMissing: boolean;
  changeLocale: (locale: RuntimeLocale) => void;
}
