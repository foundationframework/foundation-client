// @ottili/foundation-client — subpath "./legacy-v1-adapter"
//
// The time-boxed v1 facade: `ADP-F-BOOTSTRAP-V1`, registered in the R0 adapter register with an
// introduction date, an expiry, a traffic metric, a failure metric and a removal gate.
//
// Two things live here and they are different in kind.
//
// The *package* facade re-exposes the v1 TypeScript surface — the names an existing HQ, LD3 or
// Console module imports today — over the v2 implementation. It contains no behaviour: every
// function delegates, counts a deprecation and returns what v2 returned. That is what makes it
// removable; a facade that "helpfully" smoothed a difference would be a second implementation
// with its own bugs and its own migration.
//
// The *wire* facade translates a v1 bootstrap body into the v2 read model, and it is where the
// rule about silent fallback bites. A v1 body has no session generation, no scope epoch and no
// policy or entitlement revision — those are things `services/auth`, `services/company` and
// `services/policy` know and v1 never recorded. An adapter that filled them in with a zero, a
// timestamp or a hash of the payload would be manufacturing exactly the authority the v2
// contract exists to carry. So it does not: those facts are *parameters*, supplied by the caller
// from the live v2 authority, and a caller that cannot supply them gets a refusal.
//
// `expiresBy` is enforced in code rather than documented. An adapter whose expiry is only
// written down is an adapter that outlives its removal gate.

import { validateFoundationBootstrap } from '@ottili/foundation-contracts/bootstrap';
import type { FoundationBootstrap } from '@ottili/foundation-contracts/bootstrap';
import { readBootstrap, readPreferences } from '@ottili/foundation-core/context';
import type { FoundationContext, FoundationPreferences } from '@ottili/foundation-core/context';

export const MODULE_ID = 'ottili.foundation.client/legacy-v1-adapter' as const;

export const ADAPTER_ID = 'ADP-F-BOOTSTRAP-V1' as const;
export const SOURCE_CONTRACT = 'contract://legacy/unified-api/v1' as const;
export const TARGET_CONTRACT = 'contract://platform/foundation/v2' as const;
/** From the R0 adapter register. Enforced below, not merely recorded. */
export const EXPIRES_BY = '2027-08-27' as const;

export type AdapterRejection =
  | 'adapter_expired'
  | 'not_an_object'
  | 'already_v2'
  | 'missing_v1_field'
  | 'authority_not_supplied'
  | 'translation_invalid';

export type AdapterResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: AdapterRejection; readonly detail: string };

/**
 * Traffic and failure counters, matching the register's metric names.
 *
 * Counted in the adapter rather than by its callers, because the register's removal gate is
 * "zero requests for a window" and a count that depends on every caller remembering to
 * increment it is a count that reads zero for the wrong reason.
 */
export class AdapterCounters {
  readonly #requests = new Map<string, number>();
  readonly #failures = new Map<string, number>();

  public countRequest(operation: string): void {
    this.#requests.set(operation, (this.#requests.get(operation) ?? 0) + 1);
  }

  public countFailure(reason: string): void {
    this.#failures.set(reason, (this.#failures.get(reason) ?? 0) + 1);
  }

  public requests(operation?: string): number {
    if (operation !== undefined) return this.#requests.get(operation) ?? 0;
    let total = 0;
    for (const n of this.#requests.values()) total += n;
    return total;
  }

  public failures(reason?: string): number {
    if (reason !== undefined) return this.#failures.get(reason) ?? 0;
    let total = 0;
    for (const n of this.#failures.values()) total += n;
    return total;
  }

  public snapshot(): Readonly<Record<string, number>> {
    return Object.freeze({
      [`adapter_requests_total{adapter="${ADAPTER_ID}"}`]: this.requests(),
      [`adapter_translation_failures_total{adapter="${ADAPTER_ID}"}`]: this.failures(),
    });
  }
}

/**
 * The v2-only facts a v1 payload cannot carry.
 *
 * Every member is required and none has a default. That is the whole design: a caller who does
 * not have these has not spoken to the v2 authority, and the correct outcome is a refusal rather
 * than a bootstrap that looks complete.
 */
export interface V2Authority {
  readonly revision: string;
  readonly generation: number;
  readonly scopeEpoch: number;
  readonly policyRevision: string;
  readonly entitlementRevision: string;
  readonly customizationRevision: string;
  readonly manifestRevision: string;
  readonly manifests: FoundationBootstrap['manifests'];
  readonly generatedAt: string;
  readonly realtime: FoundationBootstrap['realtime'];
}

export interface LegacyAdapterOptions {
  readonly nowIso: string;
  readonly counters?: AdapterCounters;
}

function expired(nowIso: string): boolean {
  const now = Date.parse(nowIso);
  const limit = Date.parse(`${EXPIRES_BY}T00:00:00Z`);
  // An unreadable clock counts as expired. The alternative is an adapter that keeps translating
  // whenever it cannot tell the time, which is the direction that outlives its removal gate.
  return Number.isNaN(now) || now >= limit;
}

const fail = <T>(
  counters: AdapterCounters | undefined,
  reason: AdapterRejection,
  detail: string,
): AdapterResult<T> => {
  counters?.countFailure(reason);
  return { ok: false, reason, detail };
};

/**
 * Translate a v1 bootstrap body into the v2 read model.
 *
 * Shape only. Every field that exists in v1 is mapped from v1; every field that does not is
 * taken from `authority`. The result is validated against the canonical v2 schema before it is
 * returned, so the adapter cannot emit something the rest of the runtime would then refuse — an
 * adapter that produced almost-valid output would move the failure from here to a caller who has
 * no idea a translation happened.
 */
export function adaptV1Bootstrap(
  body: unknown,
  authority: V2Authority,
  options: LegacyAdapterOptions,
): AdapterResult<FoundationContext> {
  const counters = options.counters;
  counters?.countRequest('bootstrap');

  if (expired(options.nowIso)) {
    return fail(counters, 'adapter_expired', `${ADAPTER_ID} expired on ${EXPIRES_BY}`);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return fail(counters, 'not_an_object', 'a v1 bootstrap body must be a JSON object');
  }
  const v1 = body as Record<string, unknown>;
  if (v1['schema_version'] === 'ottili.foundation.bootstrap/v2') {
    // A v2 body reaching the v1 adapter means the caller routed it wrongly. Passing it through
    // would hide a routing bug behind a translation that happens to be a no-op.
    return fail(
      counters,
      'already_v2',
      'this body is already a v2 bootstrap; do not route it here',
    );
  }

  const actor = v1['actor'] as Record<string, unknown> | undefined;
  const session = v1['session'] as Record<string, unknown> | undefined;
  const company = v1['company'] as Record<string, unknown> | undefined;
  const product = v1['product'] as Record<string, unknown> | undefined;
  const preferences = v1['preferences'] as Record<string, unknown> | undefined;
  const authorization = v1['authorization'] as Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries({
    actor,
    session,
    company,
    product,
    preferences,
    authorization,
  })) {
    if (value === undefined) {
      return fail(counters, 'missing_v1_field', `the v1 body has no "${name}" member`);
    }
  }

  const translated = {
    schema_version: 'ottili.foundation.bootstrap/v2',
    revision: authority.revision,
    generated_at: authority.generatedAt,
    session: {
      session_id: session?.['session_id'],
      generation: authority.generation,
      scope_epoch: authority.scopeEpoch,
      expires_at: session?.['expires_at'],
      assurance_level: session?.['auth_assurance_level'],
      reauthentication_required: session?.['reauthentication_required'],
    },
    // v1 had neither search projections nor notification templates; the faithful v2 value is the
    // empty list for each (both are required by v2).
    search_projections: [],
    notification_templates: [],
    actor: {
      subject_id: actor?.['user_id'],
      actor_type: 'user',
      display_name: actor?.['display_name'],
      avatar_url: actor?.['avatar_url'] ?? null,
      operator_context_id: null,
    },
    company: {
      company_id: company?.['company_id'],
      slug: company?.['slug'],
      display_name: company?.['display_name'],
      context_revision: company?.['context_revision'],
      // v1 recorded a boolean `is_company_admin` and a global `superadmin` role. Neither maps to
      // a v2 membership role — `O@5af72b13:packages/foundation/auth` made a superadmin a company
      // admin in *every* company — and guessing one would re-create exactly that defect. The
      // least-privileged role is used, and the caller is expected to have taken the real one
      // from `services/company`.
      membership_role: 'viewer',
    },
    product: {
      product_id: product?.['product_id'],
      grant_state: product?.['grant_state'],
      manifest_revision: authority.manifestRevision,
    },
    permissions: {
      policy_revision: authority.policyRevision,
      granted: authorization?.['permissions'] ?? [],
    },
    entitlements: {
      snapshot_revision: authority.entitlementRevision,
      products: [],
      capabilities: authorization?.['entitlements'] ?? [],
      limits: Object.entries(
        (authorization?.['limits'] as Record<string, number> | undefined) ?? {},
      ).map(([limit_id, value]) => ({ limit_id, value })),
    },
    customization: {
      revision: authority.customizationRevision,
      theme_id:
        ((v1['branding'] as Record<string, unknown> | undefined)?.['effective_theme_id'] as
          | string
          | undefined) ?? 'ottili',
      density: preferences?.['density'],
      logo_url: null,
    },
    navigation: [],
    actions: [],
    capabilities: [],
    preferences: {
      locale: preferences?.['locale'],
      timezone: preferences?.['timezone'],
      currency: preferences?.['currency'],
      theme: preferences?.['theme'],
      density: preferences?.['density'],
      reduced_motion: preferences?.['reduced_motion'],
      high_contrast: preferences?.['high_contrast'],
      ui_scale: preferences?.['ui_scale'],
      screen_reader_optimized: preferences?.['screen_reader_optimized'],
    },
    manifests: authority.manifests,
    services: [],
    realtime: authority.realtime,
  };

  /*
   * A JSON round-trip before validating.
   *
   * A v1 body missing a member produces `undefined` at that key, and `undefined` is not JSON —
   * the validator refuses to look at it at all and throws rather than reporting a violation.
   * Serialising first turns "present and undefined" into "absent", which is what it actually is,
   * and the missing member is then reported as the `required` violation it should have been.
   */
  const wire = JSON.parse(JSON.stringify(translated)) as unknown;
  const violations = validateFoundationBootstrap(wire);
  if (violations.length > 0) {
    // The v1 body was well-formed as far as v1 went and still does not make a valid v2 read
    // model — a missing preference, an out-of-range scale, a slug v2 will not accept. Refused
    // rather than coerced: coercion here is exactly the `String(wire.locale ?? "en")` this
    // milestone removes.
    // The violation is named, not summarised. "the translation failed" is a report nobody can
    // act on; "$.company.membership_role: enum" tells a migrating consumer exactly which v1
    // field has no v2 meaning.
    return fail(
      counters,
      'translation_invalid',
      `the translated body fails the v2 contract at ${violations[0]?.path}: ${violations[0]?.message}`,
    );
  }
  const read = readBootstrap(wire);
  if (!read.ok) return fail(counters, 'translation_invalid', read.reason);
  return { ok: true, value: read.value };
}

/**
 * Translate a v1 preferences body.
 *
 * The one v1 shape that needs no v2 authority, because preferences carry no revision of their
 * own. It still refuses a partial body — which is the entire point of the exercise, since the v1
 * client's own mapper is what turned a partial body into a complete-looking object.
 */
export function adaptV1Preferences(
  body: unknown,
  options: LegacyAdapterOptions,
): AdapterResult<FoundationPreferences> {
  const counters = options.counters;
  counters?.countRequest('preferences');
  if (expired(options.nowIso)) {
    return fail(counters, 'adapter_expired', `${ADAPTER_ID} expired on ${EXPIRES_BY}`);
  }
  const read = readPreferences(body);
  if (!read.ok) return fail(counters, 'translation_invalid', read.reason);
  return { ok: true, value: read.value };
}

// ------------------------------------------------------------------- the v1 package facade
//
// Deprecated names, kept compiling for one major release window. Each one delegates and counts;
// none of them decides anything.

export interface DeprecationSink {
  (symbol: string, replacement: string): void;
}

let sink: DeprecationSink | null = null;

/** Install a deprecation reporter. Without one the facade is silent but still counted. */
export function onDeprecatedUse(reporter: DeprecationSink | null): void {
  sink = reporter;
}

function deprecated<T>(symbol: string, replacement: string, value: T): T {
  sink?.(symbol, replacement);
  return value;
}

/** @deprecated Use `readPreferences` from `@ottili/foundation-core/context`. */
export function fromWirePreferences(
  wire: unknown,
  options: LegacyAdapterOptions,
): AdapterResult<FoundationPreferences> {
  return deprecated(
    'fromWirePreferences',
    '@ottili/foundation-core/context#readPreferences',
    adaptV1Preferences(wire, options),
  );
}

/** @deprecated Use `readBootstrap` from `@ottili/foundation-core/context`. */
export function contextFromBootstrap(
  body: unknown,
  authority: V2Authority,
  options: LegacyAdapterOptions,
): AdapterResult<FoundationContext> {
  return deprecated(
    'contextFromBootstrap',
    '@ottili/foundation-core/context#readBootstrap',
    adaptV1Bootstrap(body, authority, options),
  );
}

/** The register record this module implements, as data, so a gate can compare the two. */
export const ADAPTER_RECORD = Object.freeze({
  adapter_id: ADAPTER_ID,
  owner: 'platform.foundation',
  source_contract: SOURCE_CONTRACT,
  target_contract: TARGET_CONTRACT,
  expires_by: EXPIRES_BY,
});
