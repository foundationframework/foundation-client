// @ottili/foundation-client — tests/i18n/extractor
//
// The extractor, key-parity and unused-key checks. These exist so a translation gap is a build
// failure rather than a runtime surprise: a German interface missing a key the English one
// ships is worse than an untranslated one, because the reader cannot tell which half they
// are looking at.

import { describe, expect, it } from 'vitest';
import { extractMessages, keyParity, unusedKeys, referencedIcuKeys } from '../src/i18n/extractor.js';
import { DE_CATALOGUE, EN_CATALOGUE } from '../src/i18n/catalogue.js';

const src = (path: string, content: string) => ({ path, content });

describe('extractMessages', () => {
  it('finds t() call arguments', () => {
    const files = [src('a.ts', "import { t } from './i18n.js';\nt('nav.home');\nt('plural.items', { count: 1 });")];
    const found = extractMessages(files);
    expect([...found.keys()].sort()).toEqual(['nav.home', 'plural.items']);
  });
  it('records the file each key came from', () => {
    const files = [src('a.ts', "t('nav.home');"), src('b.ts', "t('nav.home');")];
    const found = extractMessages(files);
    expect([...found.get('nav.home')!].sort()).toEqual(['a.ts', 'b.ts']);
  });
  it('ignores non-t() calls', () => {
    const files = [src('a.ts', "other('nav.home');\nformat('nav.home');")];
    expect(extractMessages(files).size).toBe(0);
  });
});

describe('keyParity', () => {
  it('passes when both catalogues share a key set', () => {
    const r = keyParity({ a: 'A' }, { a: 'A' });
    expect(r.ok).toBe(true);
    expect(r.missingInDe).toEqual([]);
    expect(r.missingInEn).toEqual([]);
  });
  it('fails when German is missing a key English ships', () => {
    const r = keyParity({ a: 'A' }, { a: 'A', b: 'B' });
    expect(r.ok).toBe(false);
    expect(r.missingInDe).toEqual(['b']);
    expect(r.missingInEn).toEqual([]);
  });
  it('fails when English is missing a key German ships', () => {
    const r = keyParity({ a: 'A', b: 'B' }, { a: 'A' });
    expect(r.ok).toBe(false);
    expect(r.missingInEn).toEqual(['b']);
  });
  it('the Foundation catalogues are in parity', () => {
    const r = keyParity(DE_CATALOGUE, EN_CATALOGUE);
    expect(r.ok).toBe(true);
    expect(r.missingInDe).toEqual([]);
    expect(r.missingInEn).toEqual([]);
  });
});

describe('unusedKeys', () => {
  it('passes when every catalogue key is reached from source', () => {
    const extracted = extractMessages([src('a.ts', "t('nav.home');")]);
    const r = unusedKeys({ 'nav.home': 'Startseite' }, extracted);
    expect(r.ok).toBe(true);
    expect(r.unused).toEqual([]);
  });
  it('fails on a key no source reaches', () => {
    const extracted = extractMessages([src('a.ts', "t('nav.home');")]);
    const r = unusedKeys({ 'nav.home': 'Startseite', 'orphan.key': 'X' }, extracted);
    expect(r.ok).toBe(false);
    expect(r.unused).toEqual(['orphan.key']);
  });
});

describe('referencedIcuKeys', () => {
  it('returns the plural/select argument names', () => {
    expect(referencedIcuKeys('{count, plural, one {#} other {#}}')).toEqual(['count']);
    expect(referencedIcuKeys('{n, select, a {A} other {X}}')).toEqual(['n']);
  });
  it('returns nothing for a plain literal', () => {
    expect(referencedIcuKeys('plain text')).toEqual([]);
  });
});
