// @ottili/foundation-client — tests/i18n/icu
//
// The ICU plural/select/ordinal message renderer. The contract: `#` is replaced by the
// numeric argument, the matching plural arm is rendered, and a missing arm falls back to
// `other` (or the placeholder, so a gap is visible). German "few" (2..4) is the whole point
// of having a runtime rather than a one-off `n === 1` check.

import { describe, expect, it } from 'vitest';
import { parseIcu, renderIcu } from '../src/i18n/runtime.js';

const de = (tpl: string, values: Record<string, unknown>) => renderIcu(parseIcu(tpl), values, 'de');
const en = (tpl: string, values: Record<string, unknown>) => renderIcu(parseIcu(tpl), values, 'en');

describe('parseIcu — literal only', () => {
  it('plain text is one literal arm', () => {
    expect(parseIcu('Hello {name}')).toHaveLength(2);
    expect(parseIcu('plain text')[0]).toMatchObject({ kind: 'literal', text: 'plain text' });
  });
});

describe('renderIcu — German cardinal', () => {
  const tpl = '{count, plural, one {# Artikel} few {# Artikel} other {# Artikel}}';
  it('1 -> "1 Artikel" (one)', () => {
    expect(de(tpl, { count: 1 })).toBe('1 Artikel');
  });
  it('2, 3, 4 -> "# Artikel" (few)', () => {
    expect(de(tpl, { count: 2 })).toBe('2 Artikel');
    expect(de(tpl, { count: 3 })).toBe('3 Artikel');
    expect(de(tpl, { count: 4 })).toBe('4 Artikel');
  });
  it('0 and 5+ -> "# Artikel" (other)', () => {
    expect(de(tpl, { count: 0 })).toBe('0 Artikel');
    expect(de(tpl, { count: 5 })).toBe('5 Artikel');
  });
  it('float 1.0 is one, 1.5 is other', () => {
    expect(de(tpl, { count: 1.0 })).toBe('1 Artikel');
    expect(de(tpl, { count: 1.5 })).toBe('1.5 Artikel');
  });
});

describe('renderIcu — English cardinal', () => {
  const tpl = '{count, plural, one {# item} other {# items}}';
  it('1 -> "1 item"', () => {
    expect(en(tpl, { count: 1 })).toBe('1 item');
  });
  it('0 and 2+ -> "# items"', () => {
    expect(en(tpl, { count: 0 })).toBe('0 items');
    expect(en(tpl, { count: 2 })).toBe('2 items');
  });
  it('short form: one {one item}', () => {
    expect(en('{count, plural, one {one item} other {# items}}', { count: 1 })).toBe('one item');
  });
});

describe('renderIcu — select', () => {
  const tpl = '{n, select, a {A} b {B} other {X}}';
  it('matches known keys', () => {
    expect(de(tpl, { n: 'a' })).toBe('A');
    expect(de(tpl, { n: 'b' })).toBe('B');
  });
  it('falls back to other', () => {
    expect(de(tpl, { n: 'z' })).toBe('X');
  });
  it('missing arg renders the placeholder', () => {
    expect(de(tpl, {})).toBe('{n}');
  });
});

describe('renderIcu — ordinal', () => {
  const tpl = '{n, ordinal, one {#st} two {#nd} few {#rd} other {#th}}';
  it('English ordinals', () => {
    expect(en(tpl, { n: 1 })).toBe('1st');
    expect(en(tpl, { n: 2 })).toBe('2nd');
    expect(en(tpl, { n: 3 })).toBe('3rd');
    expect(en(tpl, { n: 4 })).toBe('4th');
    expect(en(tpl, { n: 11 })).toBe('11th');
  });
});

describe('renderIcu — mixed literal + placeholder', () => {
  it('substitutes named placeholders', () => {
    expect(de('Hello {name}', { name: 'Willi' })).toBe('Hello Willi');
  });
  it('leaves unknown placeholders in place', () => {
    expect(de('Hello {name}', {})).toBe('Hello {name}');
  });
});
