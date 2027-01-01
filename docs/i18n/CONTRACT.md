# @ottili/foundation-client — i18n runtime contract

German first, English second. ICU plural/select/ordinal. Lazy namespaces with a
missing-key detector. A pseudo-locale for layout testing. An extractor plus
key-parity and unused-key checks. Intl helpers that honour the company timezone
(default Europe/Berlin) rather than the browser's.

## Public surface (`./i18n`)

- `createI18n(options)` → `I18nRuntime`
- `negotiateLocale(requested?, accept?, company?)` → `Locale`
- `parseIcu(template)`, `renderIcu(arms, values, locale)`
- `missingKeyReport()`, `clearMissingKeyReport()`
- `buildCatalogues(product?)`, `DE_CATALOGUE`, `EN_CATALOGUE`, `FOUNDATION_CATALOGUES`
- `PLURAL_RULES`, `pluralCategory(locale, n, kind?)`

## SSR-safety

No `window`/`document` at import time, no module-load side effects, no global
state. Every runtime is created by `createI18n` and handed to the UI layer.

## Locale order

1. Explicit request (`requested`)
2. `Accept-Language`
3. Company default (German)
4. Unsupported → English

The pseudo-locale (`pseudo`) is negotiable but has no catalogue: it renders the
German text and then transforms it, so layout bugs show up in a language nobody
speaks.
