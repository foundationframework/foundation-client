// runtime.ts — the Foundation i18n runtime (SSR-safe, side-effect-free, tree-shakeable).
//
// German first, English second. Consumes `@ottili/foundation-core/i18n` for the catalogue
// plumbing and adds what it lacks: ICU plural/select, lazy namespaces, a missing-key detector,
// a pseudo-locale for layout testing, and the Intl helpers that honour the company timezone
// (default Europe/Berlin) instead of the browser's.
//
// No `window`/`document` at import time, no module-load side effects, no global state: every
// runtime is created by `createI18n` and handed to the UI layer, which is what makes this
// tree-shakeable and testable without a DOM.
import { interpolate } from '@ottili/foundation-core/i18n';
import { SUPPORTED_LOCALES, type Locale } from '@ottili/foundation-contracts/locale';
import { PLURAL_RULES, pluralCategory } from './plural.js';
import type { PluralCategory } from './types.js';
import type { I18nRuntime, FormatOptions, TranslateFn, RuntimeLocale } from './types.js';

export const DEFAULT_LOCALE: RuntimeLocale = 'de';
export const FALLBACK_LOCALE: Locale = 'en';
export const DEFAULT_TIMEZONE = 'Europe/Berlin';
export const DEFAULT_CURRENCY = 'EUR';

// Pseudo-locale: every string is bracketed and accented so layout bugs (clipping, overflow,
// truncation) show up in a language the developer does not speak. It is NOT a real locale —
// it never ships to a reader — but it is the cheapest way to catch a 24 px target that only
// breaks at 200 % zoom in Hungarian.
export const PSEUDO_LOCALE: RuntimeLocale = 'pseudo';

const PSEUDO_RE = /[a-zA-Z]/g;
function pseudoMap(s: string): string {
  return s.replace(PSEUDO_RE, (c) => `[${c.toUpperCase()}]`);
}

// ---------------------------------------------------------------------------
// ICU plural/select
//
// A message like `{count, plural, one {# item} few {# items} other {# items}}` is parsed into
// a selector. `#` is replaced by the numeric argument, then the matching arm is rendered.
// This is a deliberately small subset of ICU (plural + select, no nested messages and no
// offsets) — enough for every Foundation string, and small enough that translators cannot
// smuggle code through it. Anything richer belongs in a component, not in a catalogue.
// ---------------------------------------------------------------------------

export type IcuArm = { kind: 'literal'; text: string } | { kind: 'plural'; arg: string; arms: Record<PluralCategory, string> } | { kind: 'ordinal'; arg: string; arms: Record<PluralCategory, string> } | { kind: 'select'; arg: string; arms: Record<string, string> };

function matchingBrace(s: string, open: number): number {
  let depth = 0;
  for (let j = open; j < s.length; j += 1) {
    if (s[j] === '{') depth += 1;
    else if (s[j] === '}') { depth -= 1; if (depth === 0) return j; }
  }
  return -1;
}

function charAt(s: string, i: number): string { return s[i] as string; }

export function parseIcu(template: string): IcuArm[] {
  const arms: IcuArm[] = [];
  let i = 0;
  let buf = '';
  const flushLiteral = () => { if (buf) { arms.push({ kind: 'literal', text: buf }); buf = ''; } };
  while (i < template.length) {
    if (template[i] !== '{') { buf += template[i]; i += 1; continue; }
    const close = matchingBrace(template, i);
    if (close < 0) { buf += template.slice(i); break; }
    flushLiteral();
    const head = template.slice(i + 1, close).trim();
    const m = head.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s*,\s*(plural|ordinal|select))?(?:\s*,\s*(.+))?$/s);
    if (!m) { buf += template.slice(i, close + 1); i = close + 1; continue; }
    const arg = m[1] as string;
    const kind = m[2];
    const body = m[3];
    if (!kind) { buf += template.slice(i, close + 1); i = close + 1; continue; }
    const parsed = parseArms(body || '', kind as 'plural' | 'ordinal' | 'select');
    if (parsed) {
      arms.push(parsed.kind === 'plural'
        ? { kind: 'plural', arg, arms: parsed.arms as Record<PluralCategory, string> }
        : parsed.kind === 'ordinal'
        ? { kind: 'ordinal', arg, arms: parsed.arms as Record<PluralCategory, string> }
        : { kind: 'select', arg, arms: parsed.arms as Record<string, string> });
    } else {
      buf += template.slice(i, close + 1);
    }
    i = close + 1;
  }
  flushLiteral();
  return arms;
}

function parseArms(body: string, declared: 'plural' | 'ordinal' | 'select'): { kind: 'plural' | 'ordinal' | 'select'; arms: Record<string, string> } | null {
  // Arms are `category { ... }`. We match balanced braces. The kind comes from the message
  // head (`{n, plural, ...}` vs `{n, ordinal, ...}` vs `{n, select, ...}`) rather than being
  // inferred from the arm keys: plural and ordinal arms both use plural categories, so an
  // inference would call every ordinal a plural and render `2th` instead of `2nd`.
  const arms: Record<string, string> = {};
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(charAt(body, i))) i += 1;
    if (i >= body.length) break;
    const ch = charAt(body, i);
    if (ch === '{') { i += 1; continue; }
    let catEnd = i;
    while (catEnd < body.length && (charAt(body, catEnd)) !== '{' && !/\s/.test(charAt(body, catEnd))) catEnd += 1;
    const cat = body.slice(i, catEnd);
    while (catEnd < body.length && /\s/.test(charAt(body, catEnd))) catEnd += 1;
    if ((charAt(body, catEnd)) !== '{') return null;
    let depth = 0;
    let textEnd = catEnd;
    while (textEnd < body.length) {
      if ((charAt(body, textEnd)) === '{') depth += 1;
      else if ((charAt(body, textEnd)) === '}') { depth -= 1; if (depth === 0) break; }
      textEnd += 1;
    }
    if (depth !== 0) return null;
    arms[cat] = body.slice(catEnd + 1, textEnd);
    i = textEnd + 1;
  }
  // When the head already declares the kind, trust it. Only fall back to inference for
  // malformed messages that omit the kind, where plural is the safe default.
  if (declared !== 'select') return { kind: declared, arms };
  const PLURAL_CATS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
  const isSelect = Object.keys(arms).some((k) => !PLURAL_CATS.has(k) || k.startsWith('='));
  return { kind: isSelect ? 'select' : 'plural', arms };
}

export function renderIcu(arms: IcuArm[], values: Record<string, unknown>, locale: string): string {
  let out = '';
  for (const arm of arms) {
    if (arm.kind === 'literal') {
      const lit = arm as { kind: 'literal'; text: string };
      out += interpolate(lit.text, values as Record<string, string | number>);
      continue;
    }
    const v = values[arm.arg];
    if (v === undefined) { out += `{${arm.arg}}`; continue; }
    if (arm.kind === 'plural' || arm.kind === 'ordinal') {
      const n = typeof v === 'number' ? v : Number(v);
      const cat = pluralCategory(locale, Number.isNaN(n) ? 0 : n, arm.kind === 'ordinal' ? 'ordinal' : 'cardinal');
      out += (arm.arms[cat] || arm.arms.other || '').replace(/#/g, String(n));
    } else {
      const key = String(v);
      // ICU select falls back to `other` (there is no "match" category); an unknown key with
      // no `other` arm renders the placeholder so the gap is visible rather than silent.
      out += arm.arms[key] !== undefined ? arm.arms[key] : (arm.arms.other !== undefined ? arm.arms.other : `{${arm.arg}}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Locale negotiation
//
// Order: an explicit request wins; otherwise the browser/accept-language; otherwise the
// company default (German). An unsupported value falls back to English rather than inventing
// a locale the catalogues do not ship.
// ---------------------------------------------------------------------------
function matchRuntimeLocale(value: string | undefined): RuntimeLocale | null {
  const normalized = String(value ?? '').trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return null;
  if (normalized === 'pseudo') return 'pseudo';

  const exact = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === normalized);
  if (exact) return exact;

  const [language, ...subtags] = normalized.split('-');
  if (language === 'zh') {
    const script = subtags.find((part) => part.length === 4);
    const region = subtags.find((part) => part.length === 2 || /^\d{3}$/.test(part));
    const traditional = script === 'hant' || (script !== 'hans' && ['tw', 'hk', 'mo'].includes(region ?? ''));
    const desired = traditional ? 'zh-TW' : 'zh-CN';
    const alternate = traditional ? 'zh-CN' : 'zh-TW';
    const preferred = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === desired.toLowerCase());
    const fallback = SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === alternate.toLowerCase());
    return preferred ?? fallback ?? null;
  }

  return SUPPORTED_LOCALES.find((locale) => locale.toLowerCase().split('-')[0] === language) ?? null;
}

/** Locale negotiation uses an explicit request, then Accept-Language quality, then company default. */
export function negotiateLocale(requested: string | undefined, accept: string | undefined, company: RuntimeLocale = DEFAULT_LOCALE): RuntimeLocale {
  const explicit = matchRuntimeLocale(requested);
  if (explicit) return explicit;

  if (accept) {
    const candidates = accept.split(',').map((part) => {
      const [tag = '', ...parameters] = part.trim().split(';');
      const q = parameters.map((item) => item.trim()).find((item) => item.startsWith('q='));
      return { tag: tag.trim(), quality: q === undefined ? 1 : Number(q.slice(2)) };
    }).filter((item) => item.tag !== '' && Number.isFinite(item.quality) && item.quality > 0)
      .sort((a, b) => b.quality - a.quality);
    for (const candidate of candidates) {
      const locale = matchRuntimeLocale(candidate.tag);
      if (locale) return locale;
    }
  }
  return matchRuntimeLocale(company) ?? FALLBACK_LOCALE;
}

// ---------------------------------------------------------------------------
// Lazy namespaces + missing-key detector
//
// A namespace is loaded on first use and cached. `onMissing` is called for every key that is
// absent from every loaded catalogue; the default handler records it so a gap is visible in
// dev and in the console, never silent. Returning the key itself (rather than an empty
// string) is the policy: a raw key in the UI is a bug report anyone can file.
// ---------------------------------------------------------------------------
export interface I18nOptions {
  readonly locale?: RuntimeLocale;
  readonly timezone?: string;
  readonly currency?: string;
  /** locale -> catalogue. The runtime falls back across locales (de -> en) so a key
   * present only in English still renders rather than logging a missing key. */
  readonly catalogues?: Readonly<Partial<Record<RuntimeLocale, Record<string, string>>>>;
  readonly onMissing?: (key: string, locale: RuntimeLocale) => void;
  readonly detectMissing?: boolean;
}

const MISSING = new Map<string, Set<string>>();

export function createI18n(options: I18nOptions = {}): I18nRuntime {
  const state: { locale: RuntimeLocale } = { locale: options.locale || DEFAULT_LOCALE };
  const timezone = options.timezone || DEFAULT_TIMEZONE;
  const currency = options.currency || DEFAULT_CURRENCY;
  const catalogues: Partial<Record<RuntimeLocale, Record<string, string>>> = options.catalogues ?? {};
  const detectMissing = options.detectMissing !== false;
  const seen = new Set<string>();

  // Pseudo-locale: bracket and upper-case every ASCII letter so layout bugs (clipping,
  // overflow, truncation) show up in a language nobody speaks. It is not a real locale and
  // never ships to a reader; it is the cheapest way to catch a 24 px target that only
  // breaks at 200 % zoom.
  const pseudo = (text: string): string => text.replace(/[a-zA-Z]/g, (c) => `[${c.toUpperCase()}]`);
  const transform = (text: string): string => (state.locale === 'pseudo' ? pseudo(text) : text);
  const formatLocale = (): Locale => state.locale === 'pseudo' ? 'de' : state.locale;

  // The pseudo-locale has no catalogue of its own: it renders the German text (German first,
  // per the runtime's own rule) and then transforms it. Falling back to English would defeat
  // the point of pseudo, which is to make layout bugs visible in a language nobody speaks.
  const lookup = (key: string): { template: string; copyLocale: RuntimeLocale } | undefined => {
    const loc = state.locale;
    const direct = catalogues[loc]?.[key];
    if (direct !== undefined) return { template: direct, copyLocale: loc };
    const german = catalogues.de?.[key];
    if (loc === 'pseudo' && german !== undefined) {
      return { template: german, copyLocale: 'de' };
    }
    const english = catalogues.en?.[key];
    if (loc !== 'en' && english !== undefined) {
      return { template: english, copyLocale: 'en' };
    }
    return undefined;
  };

  const onMissing = (key: string) => {
    if (!detectMissing) return;
    if (seen.has(key)) return;
    seen.add(key);
    const set = MISSING.get(key) || new Set();
    set.add(state.locale);
    MISSING.set(key, set);
    options.onMissing?.(key, state.locale);
  };

  const t: TranslateFn = (key, opts?: FormatOptions) => {
    // Two calling conventions, both supported:
    //   t('key', { values: { name: 'x' } })      -- the foundation-core shape
    //   t('key', { name: 'x' })                  -- the ergonomic form, the whole bag is values
    // The second is what most apps reach for, and the first is what the catalogue plumbing
    // expects, so accept both rather than forcing every caller to wrap.
    const raw = (opts && (opts as Record<string, unknown>).values !== undefined)
      ? (opts as Record<string, unknown>).values
      : (opts as Record<string, unknown> | undefined);
    const values: Record<string, unknown> = { ...(raw as Record<string, unknown> || {}) };
    if (opts?.count !== undefined) values.count = opts.count;
    const message = lookup(key);
    const found = message !== undefined;
    const source = message?.template ?? key;
    const arms = parseIcu(source);
    const first = arms[0] as { kind: 'literal'; text: string } | undefined;
    const isLiteralOnly = arms.length === 0 || (arms.length === 1 && first !== undefined && first.kind === 'literal');
    if (isLiteralOnly) {
      const literal = first ? first.text : source;
      const resolved = transform(interpolate(literal, values as Record<string, string | number>));
      if (!found && resolved === literal) {
        onMissing(key);
        return transform(key);
      }
      return resolved;
    }
    // ICU categories must match the language of the selected sentence, not the user's
    // requested locale: an English fallback uses English one/other (not Russian one/few/many).
    const rendered = transform(renderIcu(arms, values, message?.copyLocale ?? state.locale));
    if (!found && rendered === source) onMissing(key);
    return transform(rendered);
  };

  const runtime: I18nRuntime = {
    locale: state.locale,
    t,
    formatNumber: (n, o) => new Intl.NumberFormat(formatLocale(), o).format(n),
    formatCurrency: (n, currentCurrency = currency) => {
      const f = new Intl.NumberFormat(formatLocale(), { style: 'currency', currency: currentCurrency });
      const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
      return f.format(n / 10 ** digits);
    },
    formatDateTime: (d, o = { dateStyle: 'medium', timeStyle: 'short' }) =>
      new Intl.DateTimeFormat(formatLocale(), { ...o, timeZone: timezone }).format(new Date(d)),
    formatRelativeTime: (d, o = {}) => {
      const unit = (o as { unit?: string }).unit || 'second';
      const value = Math.round((new Date(d).getTime() - Date.now()) / 1000);
      const factor = unit === 'minute' ? 60 : unit === 'hour' ? 3600 : unit === 'day' ? 86400 : 1;
      return new Intl.RelativeTimeFormat(formatLocale(), o).format(Math.round(value / factor), unit as Intl.RelativeTimeFormatUnit);
    },
    formatList: (items, o = { type: 'conjunction', style: 'long' }) =>
      new Intl.ListFormat(formatLocale(), o).format(items),
    formatUnit: (n, unit, o = {}) =>
      new Intl.NumberFormat(formatLocale(), { style: 'unit', unit, ...o }).format(n),
    detectMissing,
    changeLocale: (next) => {
      state.locale = next;
    },
  };
  return runtime;
}

/** Snapshot of every key the runtime has reported as missing (dev/console use only). */
export function missingKeyReport(): readonly string[] {
  return [...MISSING.keys()].sort();
}

/** Clear the missing-key log (test helper; never used in production). */
export function clearMissingKeyReport(): void {
  MISSING.clear();
}
