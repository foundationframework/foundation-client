// extractor.ts — i18n catalogue extractor, key-parity and unused-key checks.
//
// Pure: it takes a list of already-read source files and returns the message map. Walking the
// filesystem is the caller's job, which keeps this module dependency-light (no `node:fs`,
// no `node:path`) and side-effect-free, the same contract every contract package in this
// repository keeps. The CLI in `tooling/i18n/extract.mjs` does the walking and calls this.
import { parseIcu } from './runtime.js';

/** A source file the extractor has already read. */
export interface SourceFile {
  readonly path: string;
  readonly content: string;
}

export interface ExtractorOptions {
  /** Regex matching a call that carries a translatable message. Default matches `t('key')`
   *  and `t("key")` and `t(\`key\`)`. */
  readonly callPattern?: RegExp;
}

const DEFAULT_CALL_PATTERN = /\bt\(\s*['"`]([^'"`]+)['"`]/g;

/** Extract message strings from source files. */
export function extractMessages(files: readonly SourceFile[], opts: ExtractorOptions = {}): Map<string, Set<string>> {
  const callPattern = opts.callPattern ?? DEFAULT_CALL_PATTERN;
  const found = new Map<string, Set<string>>();
  for (const f of files) {
    let m: RegExpExecArray | null;
    callPattern.lastIndex = 0;
    while ((m = callPattern.exec(f.content)) !== null) {
      const key = m[1];
      if (!key) continue;
      if (!found.has(key)) found.set(key, new Set());
      found.get(key)!.add(f.path);
    }
  }
  return found;
}

/** Every ICU placeholder referenced by a message (so a missing `other` arm is a parity error). */
export function referencedIcuKeys(message: string): string[] {
  const arms = parseIcu(message);
  const keys: string[] = [];
  for (const arm of arms) {
    if (arm.kind === 'literal') continue;
    keys.push(arm.arg);
  }
  return keys;
}

export interface ParityResult {
  ok: boolean;
  missingInDe: string[];
  missingInEn: string[];
  extraInDe: string[];
  extraInEn: string[];
}

/** Key parity between two catalogues. */
export function keyParity(de: Record<string, string>, en: Record<string, string>): ParityResult {
  const deKeys = new Set(Object.keys(de));
  const enKeys = new Set(Object.keys(en));
  const missingInDe = [...enKeys].filter((k) => !deKeys.has(k));
  const missingInEn = [...deKeys].filter((k) => !enKeys.has(k));
  return {
    ok: missingInDe.length === 0 && missingInEn.length === 0,
    missingInDe,
    missingInEn,
    extraInDe: missingInEn,
    extraInEn: missingInDe,
  };
}

export interface UnusedResult {
  ok: boolean;
  unused: string[];
}

/** Unused keys: in a catalogue but never extracted from source. */
export function unusedKeys(catalogue: Record<string, string>, extracted: Map<string, Set<string>>): UnusedResult {
  const unused = Object.keys(catalogue).filter((k) => !extracted.has(k));
  return { ok: unused.length === 0, unused };
}
