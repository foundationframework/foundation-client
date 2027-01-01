// @ottili/foundation-client — tests/i18n/runtime
//
// The runtime: createI18n, catalogue lookup with de->en fallback, missing-key detection,
// pseudo-locale, locale negotiation, and the Intl helpers that honour the company timezone
// (Europe/Berlin) rather than the browser's.

import { describe, expect, it, beforeEach } from 'vitest';
import {
  createI18n,
  negotiateLocale,
  clearMissingKeyReport,
  missingKeyReport,
} from '../src/i18n/runtime.js';
import { DE_CATALOGUE, EN_CATALOGUE, buildCatalogues } from '../src/i18n/catalogue.js';

const de = () => createI18n({ locale: 'de', catalogues: buildCatalogues() });
const en = () => createI18n({ locale: 'en', catalogues: buildCatalogues() });

describe('createI18n — catalogue lookup', () => {
  it('renders German first', () => {
    expect(de().t('nav.home')).toBe('Startseite');
  });
  it('renders English', () => {
    expect(en().t('nav.home')).toBe('Home');
  });
  it('falls back de -> en for a key only in English', () => {
    expect(de().t('app.name')).toBe('Ottili Plattform');
  });
});

describe('createI18n — ICU plural', () => {
  it('German few (2..4)', () => {
    const r = de();
    expect(r.t('plural.items', { count: 1 })).toBe('1 Artikel');
    expect(r.t('plural.items', { count: 2 })).toBe('2 Artikel');
    expect(r.t('plural.items', { count: 3 })).toBe('3 Artikel');
    expect(r.t('plural.items', { count: 4 })).toBe('4 Artikel');
    expect(r.t('plural.items', { count: 5 })).toBe('5 Artikel');
  });
  it('English one/other', () => {
    const r = en();
    expect(r.t('plural.items', { count: 1 })).toBe('1 item');
    expect(r.t('plural.items', { count: 2 })).toBe('2 items');
  });
  it('short form one {one item}', () => {
    expect(en().t('plural.items.short', { count: 1 })).toBe('one item');
  });
});

describe('createI18n — missing-key detection', () => {
  beforeEach(() => clearMissingKeyReport());
  it('returns the key itself and logs it', () => {
    const r = de();
    expect(r.t('does.not.exist')).toBe('does.not.exist');
    expect(missingKeyReport()).toContain('does.not.exist');
  });
  it('does not log when detectMissing is false', () => {
    clearMissingKeyReport();
    const r = createI18n({ locale: 'de', catalogues: buildCatalogues(), detectMissing: false });
    r.t('does.not.exist');
    expect(missingKeyReport()).toEqual([]);
  });
  it('does not log a key that resolves', () => {
    clearMissingKeyReport();
    de().t('nav.home');
    expect(missingKeyReport()).toEqual([]);
  });
});

describe('createI18n — pseudo-locale', () => {
  it('brackets and upper-cases letters', () => {
    const r = createI18n({ locale: 'pseudo', catalogues: buildCatalogues() });
    expect(r.t('nav.home')).toBe('[S][T][A][R][T][S][E][I][T][E]');
  });
});

describe('createI18n — Intl helpers', () => {
  it('formatCurrency renders EUR in German notation', () => {
    expect(de().formatCurrency(1999)).toBe('19,99 €');
  });
  it('formatCurrency honours an explicit currency and keeps the configured default', () => {
    const runtime = createI18n({ locale: 'de', currency: 'EUR' });
    expect(runtime.formatCurrency(1999)).toBe('19,99 €');
    expect(runtime.formatCurrency(1999, 'USD')).toBe(new Intl.NumberFormat('de', { style: 'currency', currency: 'USD' }).format(19.99));
    expect(runtime.formatCurrency(1999, 'JPY')).toBe(new Intl.NumberFormat('de', { style: 'currency', currency: 'JPY' }).format(1999));
  });
  it('formatNumber uses German grouping', () => {
    expect(de().formatNumber(1234.5)).toBe('1.234,5');
  });
  it('formatDateTime honours Europe/Berlin (CEST in October)', () => {
    // 12:00 UTC is 14:00 CEST in October.
    expect(de().formatDateTime('2026-10-16T12:00:00Z')).toBe('16.10.2026, 14:00');
  });
  it('formatList uses German conjunction', () => {
    expect(de().formatList(['a', 'b', 'c'])).toBe('a, b und c');
  });
  it('formatUnit renders km', () => {
    expect(de().formatUnit(5, 'kilometer')).toBe('5 km');
  });
  it('formatRelativeTime renders German', () => {
    expect(de().formatRelativeTime(Date.now() - 120000, { unit: 'minute' })).toBe('vor 2 Minuten');
  });
});

describe('createI18n — changeLocale', () => {
  it('switches the active locale', () => {
    const r = de();
    expect(r.t('nav.home')).toBe('Startseite');
    r.changeLocale('en');
    expect(r.t('nav.home')).toBe('Home');
  });
});

describe('negotiateLocale', () => {
  it('requested wins', () => {
    expect(negotiateLocale('en', 'de')).toBe('en');
  });
  it('accept-language fallback', () => {
    expect(negotiateLocale(undefined, 'de;q=0.9,en;q=0.8')).toBe('de');
  });
  it('company default', () => {
    expect(negotiateLocale(undefined, undefined, 'de')).toBe('de');
  });
  it('unsupported requested falls back to accept-language, then company default', () => {
    expect(negotiateLocale('xx', 'en', 'de')).toBe('en');
    expect(negotiateLocale('xx', undefined, 'de')).toBe('de');
  });
  it('pseudo is negotiable', () => {
    expect(negotiateLocale('pseudo', undefined)).toBe('pseudo');
  });
  it('matches regional languages and Chinese scripts without truncating them', () => {
    expect(negotiateLocale('fr-FR', undefined)).toBe('fr');
    expect(negotiateLocale('ru-RU', undefined)).toBe('ru');
    expect(negotiateLocale('zh-Hans-CN', undefined)).toBe('zh-CN');
    expect(negotiateLocale('zh-Hant-HK', undefined)).toBe('zh-TW');
    expect(negotiateLocale(undefined, 'pt-BR;q=0.9,zh-Hant-HK;q=0.8,fr-FR;q=0.7')).toBe('zh-TW');
  });
});

describe('buildCatalogues', () => {
  it('product overrides Foundation', () => {
    const cs = buildCatalogues({ 'app.title': 'My Product' });
    expect(cs.de['app.title']).toBe('My Product');
    expect(cs.en['app.title']).toBe('My Product');
  });
  it('Foundation keys survive', () => {
    const cs = buildCatalogues();
    expect(cs.de['nav.home']).toBe('Startseite');
    expect(cs.en['nav.home']).toBe('Home');
  });
});


describe('createI18n — runtime locales vs translated catalogue coverage', () => {
  it('keeps the requested locale for Intl while using English source copy until translated', () => {
    const r = createI18n({ locale: 'ru', catalogues: buildCatalogues() });
    expect(r.locale).toBe('ru');
    expect(r.t('nav.home')).toBe('Home');
    expect(r.formatNumber(1234.5)).toBe(new Intl.NumberFormat('ru').format(1234.5));
    r.changeLocale('zh-TW');
    expect(r.locale).toBe('zh-TW');
    expect(r.t('nav.home')).toBe('Home');
    expect(r.formatNumber(1234.5)).toBe(new Intl.NumberFormat('zh-TW').format(1234.5));
  });
});

describe('createI18n — pseudo locale Intl formatting', () => {
  it('uses the German display locale for pseudo-locale number, date, relative and list formatting', () => {
    const runtime = createI18n({
      locale: 'pseudo',
      timezone: 'UTC',
      catalogues: {
        en: { 'nav.home': 'Home' },
        de: { 'nav.home': 'Startseite' },
      },
    });
    expect(runtime.t('nav.home')).toContain('[S]');
    expect(runtime.formatNumber(1234.5)).toBe(new Intl.NumberFormat('de').format(1234.5));
    expect(runtime.formatCurrency(123450, 'EUR')).toBe(new Intl.NumberFormat('de', { style: 'currency', currency: 'EUR' }).format(1234.5));
    expect(runtime.formatDateTime(new Date('2026-12-21T12:00:00Z'), { dateStyle: 'medium', timeStyle: 'short' }))
      .toBe(new Intl.DateTimeFormat('de', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date('2026-12-21T12:00:00Z')));
    expect(runtime.formatRelativeTime(new Date(Date.now() - 3600000), { unit: 'hour', numeric: 'auto' })).toBe(new Intl.RelativeTimeFormat('de', { numeric: 'auto' }).format(-1, 'hour'));
    expect(runtime.formatList(['A', 'B'])).toBe(new Intl.ListFormat('de', { type: 'conjunction', style: 'long' }).format(['A', 'B']));
    expect(runtime.formatUnit(5, 'kilometer')).toBe(new Intl.NumberFormat('de', { style: 'unit', unit: 'kilometer' }).format(5));
  });
});

describe('createI18n — plural rules follow fallback copy language', () => {
  it('uses English one/other categories for English fallback on Russian and Chinese screens', () => {
    const catalogue = {
      en: { 'items.count': '{count, plural, one {# item} other {# items}}' },
      de: {},
    };
    const ru = createI18n({ locale: 'ru', catalogues: catalogue });
    expect(ru.t('items.count', { count: 1 })).toBe('1 item');
    expect(ru.t('items.count', { count: 21 })).toBe('21 items');
    expect(ru.t('items.count', { count: 2 })).toBe('2 items');

    const zh = createI18n({ locale: 'zh-CN', catalogues: catalogue });
    expect(zh.t('items.count', { count: 1 })).toBe('1 item');
    expect(zh.t('items.count', { count: 2 })).toBe('2 items');

    const russian = createI18n({
      locale: 'ru',
      catalogues: { ru: { 'items.count': '{count, plural, one {# товар} few {# товара} many {# товаров} other {# товара}}' } },
    });
    expect(russian.t('items.count', { count: 1 })).toBe('1 товар');
    expect(russian.t('items.count', { count: 2 })).toBe('2 товара');
    expect(russian.t('items.count', { count: 5 })).toBe('5 товаров');
  });
});
