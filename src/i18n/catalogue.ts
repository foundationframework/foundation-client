// catalogue.ts — the Foundation i18n catalogue loader (German first, English second).
//
// Catalogues are plain JSON so translators edit them without touching code. This module is the
// single place a runtime asks for one; it is dependency-light and side-effect-free (a JSON
// `import` has no side effects, and this module does not touch the filesystem at import time).
import deCommon from './locales/de/common.json' with { type: 'json' };
import enCommon from './locales/en/common.json' with { type: 'json' };

export const DE_CATALOGUE = deCommon as Record<string, string>;
export const EN_CATALOGUE = enCommon as Record<string, string>;

export const FOUNDATION_CATALOGUES = Object.freeze({
  de: DE_CATALOGUE,
  en: EN_CATALOGUE,
} as const);

/** Build the catalogue map a runtime asks for. Pass a product catalogue to layer product
 * strings on top of the Foundation ones (product wins, most specific last). */
export function buildCatalogues(product: Record<string, string> = {}) {
  return {
    de: { ...DE_CATALOGUE, ...product },
    en: { ...EN_CATALOGUE, ...product },
  } as const;
}
