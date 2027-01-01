// @ottili/foundation-client — tests/i18n/plural
//
// ICU plural/select/ordinal rule tables. German has a "few" cardinal category for the exact
// integers 2, 3 and 4; English has only one/other. These rows are the contract: a German
// interface that says "3 Artikel" where the catalogue says "3 Artikel" is the difference
// between a product that feels native and one that does not.

import { describe, expect, it } from 'vitest';
import { pluralCategory, PLURAL_RULES } from '../src/i18n/plural.js';

describe('pluralCategory — German cardinal (few = 2..4)', () => {
  it('one for 1', () => {
    expect(pluralCategory('de', 1)).toBe('one');
  });
  it('few for 2, 3, 4', () => {
    expect(pluralCategory('de', 2)).toBe('few');
    expect(pluralCategory('de', 3)).toBe('few');
    expect(pluralCategory('de', 4)).toBe('few');
  });
  it('other for 0 and 5+', () => {
    expect(pluralCategory('de', 0)).toBe('other');
    expect(pluralCategory('de', 5)).toBe('other');
    expect(pluralCategory('de', 100)).toBe('other');
  });
  it('float 1.0 is one, 1.5 is other', () => {
    expect(pluralCategory('de', 1.0)).toBe('one');
    expect(pluralCategory('de', 1.5)).toBe('other');
  });
});

describe('pluralCategory — English cardinal (one/other only)', () => {
  it('one for 1', () => {
    expect(pluralCategory('en', 1)).toBe('one');
  });
  it('other for everything else', () => {
    expect(pluralCategory('en', 0)).toBe('other');
    expect(pluralCategory('en', 2)).toBe('other');
    expect(pluralCategory('en', 5)).toBe('other');
  });
});

describe('pluralCategory — ordinal', () => {
  it('German ordinals: 1->one, 3->few, 2/4->other', () => {
    expect(pluralCategory('de', 1, 'ordinal')).toBe('one');
    expect(pluralCategory('de', 2, 'ordinal')).toBe('other');
    expect(pluralCategory('de', 3, 'ordinal')).toBe('few');
    expect(pluralCategory('de', 4, 'ordinal')).toBe('other');
  });
  it('English ordinals: 1st, 2nd, 3rd, 4th', () => {
    expect(pluralCategory('en', 1, 'ordinal')).toBe('one');
    expect(pluralCategory('en', 2, 'ordinal')).toBe('two');
    expect(pluralCategory('en', 3, 'ordinal')).toBe('few');
    expect(pluralCategory('en', 4, 'ordinal')).toBe('other');
    expect(pluralCategory('en', 11, 'ordinal')).toBe('other');
  });
});

describe('PLURAL_RULES table', () => {
  it('ships de and en', () => {
    expect(PLURAL_RULES.de).toBeDefined();
    expect(PLURAL_RULES.en).toBeDefined();
    expect(typeof PLURAL_RULES.de.cardinal).toBe('function');
    expect(PLURAL_RULES.de.ordinal).not.toBeNull();
  });
  it('falls back to English for an unknown locale', () => {
    expect(pluralCategory('xx', 1)).toBe('one');
    expect(pluralCategory('xx', 2)).toBe('other');
  });
});
