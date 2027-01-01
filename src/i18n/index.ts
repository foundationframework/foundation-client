// @ottili/foundation-client — subpath "./i18n"
//
// The Foundation i18n runtime. German first, English second; ICU plural/select/ordinal;
// lazy namespaces with a missing-key detector; a pseudo-locale for layout testing; an
// extractor plus key-parity and unused-key checks; and the Intl helpers that honour the
// company timezone (default Europe/Berlin) instead of the browser's.
//
// SSR-safe: no `window`/`document` at import time, no module-load side effects, no global
// state. Every runtime is created by `createI18n` and handed to the UI layer.
export const MODULE_ID = 'ottili.foundation.client/i18n' as const;

export type {
  Locale,
  RuntimeLocale,
  I18nCatalog,
  PluralCategory,
  PluralRulesConfig,
  FormatOptions,
  TranslateFn,
  I18nRuntime,
  I18nOptions,
  IcuArm,
} from './types.js';

export {
  PLURAL_RULES,
  pluralCategory,
} from './plural.js';

export {
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  DEFAULT_TIMEZONE,
  DEFAULT_CURRENCY,
  PSEUDO_LOCALE,
  parseIcu,
  renderIcu,
  negotiateLocale,
  createI18n,
  missingKeyReport,
  clearMissingKeyReport,
} from './runtime.js';

export {
  DE_CATALOGUE,
  EN_CATALOGUE,
  FOUNDATION_CATALOGUES,
  buildCatalogues,
} from './catalogue.js';
