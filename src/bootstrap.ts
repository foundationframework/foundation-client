// @ottili/foundation-client — subpath "./bootstrap"
//
// The Foundation operations, as descriptors, and the bootstrap load that turns a validated
// response into a runtime context.
//
// The descriptors are the interesting part. Each one states its idempotency mode, its retry
// safety and its revision precondition, and `SdkClient` reads all three. That is what item 2's
// "retry only per idempotency policy" means mechanically: `GET /bootstrap` is safe and retried,
// `PATCH /preferences` requires a key and is retried only with one, and neither decision is made
// at a call site.
//
// The degraded snapshot is verified here rather than in `foundation-core` because verification
// needs a MAC, and `foundation-core` must stay pure. The *rules* stay in the contract package —
// TTL ceiling, allowlist, binding, key state — and this module supplies the one capability they
// cannot express.

import type { OperationDescriptor } from '@ottili/sdk-runtime';
import type { Problem } from '@ottili/foundation-contracts';
import { foundationSubSchema } from '@ottili/foundation-contracts/bootstrap';
import {
  DEGRADED_PAYLOAD_ALLOWLIST,
  MAX_SNAPSHOT_TTL_SECONDS,
  degradedSubSchema,
  findVerificationKey,
  keyUsableAt,
  payloadWithinAllowlist,
  ttlWithinCeiling,
  validateDegradedSnapshot,
} from '@ottili/foundation-contracts/bootstrap';
import type {
  FoundationBootstrap,
  DegradedNavigationSnapshot,
  DegradedVerificationSet,
  FoundationPreferenceSnapshot,
  FoundationPreferencesPatch,
  SnapshotRejection,
} from '@ottili/foundation-contracts/bootstrap';
import {
  matchesScope,
  readBootstrap,
  readPreferences,
  writePreferences,
} from '@ottili/foundation-core/context';
import type {
  FoundationContext,
  FoundationPreferences,
  ReadResult,
} from '@ottili/foundation-core/context';
import { FOUNDATION_CONTRACT_ID } from './transport.js';
import type { FoundationTransport } from './transport.js';
import type { RequestScope } from './transport.js';

export const MODULE_ID = 'ottili.foundation.client/bootstrap' as const;

/**
 * `GET /api/v2/foundation/bootstrap`.
 *
 * Safe, so it retries; no idempotency key, because a key on a read is a key that has to be
 * stored somewhere for no benefit. `revision_precondition: 'none'` because bootstrap is how a
 * client *learns* the current revision — requiring one would be circular.
 *
 * The response schema is deliberately the loosest one that is still a check: `SdkClient` owns
 * the *envelope* verdict — an unknown envelope version is refused there — and `readBootstrap`
 * owns the *payload* verdict. Naming the full bootstrap schema here as well produced two
 * validators with two vocabularies, and the outer one won: a document with an unknown
 * `schema_version` came back as a generic `contract_violation`, so a consumer could not tell
 * an out-of-date client from a misbehaving server. One payload, one owner, one reason code.
 */
export const GET_BOOTSTRAP: OperationDescriptor = Object.freeze({
  operation_id: 'foundation.bootstrap.read',
  method: 'GET',
  path: '/api/v2/foundation/bootstrap',
  contract_id: FOUNDATION_CONTRACT_ID,
  response_schema: { type: 'object' },
  idempotency: 'none',
  revision_precondition: 'none',
  retry_safety: 'safe',
});

/** `GET /api/v2/foundation/preferences`. */
export const GET_PREFERENCES: OperationDescriptor = Object.freeze({
  operation_id: 'foundation.preferences.read',
  method: 'GET',
  path: '/api/v2/foundation/preferences',
  contract_id: FOUNDATION_CONTRACT_ID,
  response_schema: foundationSubSchema('preferenceSnapshot'),
  idempotency: 'none',
  revision_precondition: 'none',
  retry_safety: 'safe',
});

/**
 * `PATCH /api/v2/foundation/preferences`.
 *
 * `idempotency: 'required'` and `retry_safety: 'idempotency_key_required'`, which together mean the runtime
 * will not retry this without a key and will reuse the same key across attempts. A fresh key per
 * attempt would make each retry a second intended write.
 *
 * The write itself belongs to the settings authority. Foundation carries the body; it does not
 * own the record, and there is no Foundation table that a preference lands in.
 */
export const PATCH_PREFERENCES: OperationDescriptor = Object.freeze({
  operation_id: 'foundation.preferences.write',
  method: 'PATCH',
  path: '/api/v2/foundation/preferences',
  contract_id: FOUNDATION_CONTRACT_ID,
  response_schema: foundationSubSchema('preferenceSnapshot'),
  request_schema: foundationSubSchema('preferencesPatch'),
  idempotency: 'required',
  revision_precondition: 'supported',
  retry_safety: 'idempotency_key_required',
});

/** `GET /api/v2/foundation/degraded-keys` — the pinned verification set. */
export const GET_DEGRADED_KEYS: OperationDescriptor = Object.freeze({
  operation_id: 'foundation.degraded_keys.read',
  method: 'GET',
  path: '/api/v2/foundation/degraded-keys',
  contract_id: 'contract://platform/foundation-degraded-navigation/v1',
  response_schema: degradedSubSchema('verificationSet'),
  idempotency: 'none',
  revision_precondition: 'none',
  retry_safety: 'safe',
});

export const FOUNDATION_OPERATIONS: readonly OperationDescriptor[] = Object.freeze([
  GET_BOOTSTRAP,
  GET_PREFERENCES,
  PATCH_PREFERENCES,
  GET_DEGRADED_KEYS,
]);

export type BootstrapOutcome =
  | {
      readonly ok: true;
      readonly context: FoundationContext;
      /**
       * The validated wire document alongside the mapped context.
       *
       * Both, because they answer different questions. The context is what authorization,
       * caching and scoping read; the document still carries the presentation blocks —
       * navigation, actions, customization, service health — which are data the shell renders
       * rather than facts the runtime decides on. Returning only the context would force a
       * second request for a payload that already arrived.
       */
      readonly document: FoundationBootstrap;
    }
  | { readonly ok: false; readonly problem: Problem }
  | {
      readonly ok: false;
      readonly contract: 'violation';
      readonly reason: string;
      readonly violations: readonly { readonly path: string; readonly keyword: string }[];
    };

export interface BootstrapRequest {
  readonly scope: RequestScope;
  readonly productId: string;
  readonly signal?: AbortSignal;
}

/**
 * Load bootstrap and map it, or fail closed.
 *
 * Two validation layers, and both earn their place. `SdkClient` checks the envelope and refuses
 * an unknown envelope version; `readBootstrap` checks the payload against the Foundation schema
 * and it separates an unknown contract version from a malformed one. A caller reaching application
 * state from here has been through both.
 */
export async function loadBootstrap(
  transport: FoundationTransport,
  request: BootstrapRequest,
): Promise<BootstrapOutcome> {
  const result = await transport.call<unknown>(GET_BOOTSTRAP, {
    scope: request.scope,
    query: { product_id: request.productId },
    ...(request.signal ? { signal: request.signal } : {}),
  });
  if (!result.ok) return { ok: false, problem: result.problem };

  const read = readBootstrap(result.data);
  if (!read.ok) {
    return { ok: false, contract: 'violation', reason: read.reason, violations: read.violations };
  }

  // The scope the response describes must be the scope that was asked for. A response for
  // another company arriving on this request is either a caching mistake in front of the
  // gateway or a routing one behind it, and rendering it would be a cross-tenant disclosure
  // that no downstream check would catch.
  const context = read.value;
  if (
    !matchesScope(context, {
      companyId: request.scope.companyId,
      productId: request.productId,
      subjectId: request.scope.subjectId,
    })
  ) {
    return {
      ok: false,
      contract: 'violation',
      reason: 'company_scope_mismatch',
      violations: [{ path: '$.company.company_id', keyword: 'const' }],
    };
  }
  return { ok: true, context, document: read.document };
}

export async function loadPreferences(
  transport: FoundationTransport,
  scope: RequestScope,
  signal?: AbortSignal,
): Promise<ReadResult<FoundationPreferences> | { readonly ok: false; readonly problem: Problem }> {
  const result = await transport.call<FoundationPreferenceSnapshot>(GET_PREFERENCES, {
    scope,
    ...(signal ? { signal } : {}),
  });
  return result.ok ? readPreferences(result.data) : { ok: false, problem: result.problem };
}

/**
 * Write a preference patch.
 *
 * Validated before it is sent. A patch with an out-of-range `ui_scale` that the server happens
 * to store is a value the next read refuses, which turns one bad write into a permanently
 * unreadable preference record.
 */
export async function savePreferences(
  transport: FoundationTransport,
  scope: RequestScope,
  patch: Partial<FoundationPreferences>,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<ReadResult<FoundationPreferences> | { readonly ok: false; readonly problem: Problem }> {
  const body = writePreferences(patch);
  if (!body.ok) return body;
  const result = await transport.call<FoundationPreferenceSnapshot>(PATCH_PREFERENCES, {
    scope,
    body: body.value satisfies FoundationPreferencesPatch,
    idempotency_key: idempotencyKey,
    ...(signal ? { signal } : {}),
  });
  return result.ok ? readPreferences(result.data) : { ok: false, problem: result.problem };
}

// --------------------------------------------------------------- the degraded snapshot, client

export interface MacPort {
  /** HMAC-SHA256 over the canonical bytes, base64url without padding. */
  hmacSha256Base64Url(keyId: string, message: string): Promise<string | null>;
  /** SHA-256 of a UTF-8 string as `sha256:<hex>`. */
  sha256(message: string): Promise<string>;
}

export interface SnapshotVerification {
  readonly actorSubjectId: string;
  readonly companyId: string;
  readonly productId: string;
  readonly nowIso: string;
  readonly keys: DegradedVerificationSet;
  readonly mac: MacPort;
}

export type SnapshotOutcome =
  | { readonly ok: true; readonly snapshot: DegradedNavigationSnapshot }
  | { readonly ok: false; readonly reason: SnapshotRejection };

/**
 * The bytes that are signed.
 *
 * The binding, in a fixed field order, with the payload represented only by its digest. Fixed
 * order rather than a canonicaliser call because this string is produced by a server in Python
 * and consumed by a client in TypeScript, and the two agreeing on a field order is a smaller
 * promise than the two agreeing on a canonicalisation of arbitrary JSON.
 */
export function snapshotSigningInput(binding: DegradedNavigationSnapshot['binding']): string {
  return [
    'ottili.foundation.degraded-navigation/v1',
    binding.actor_subject_hash,
    binding.company_id,
    binding.product_id,
    binding.issued_at,
    binding.expires_at,
    binding.key_id,
    binding.registry_revision,
    binding.payload_digest,
  ].join('\n');
}

/**
 * Verify a stored snapshot against the live session, or refuse it.
 *
 * The order of the checks is the order of cheapness, with one exception: the payload allowlist
 * runs before the signature. A snapshot whose payload carries a permission list is refused even
 * if it is perfectly signed, because a correctly signed artifact containing something chapter 25
 * forbids is a server bug that must not be papered over by a valid MAC.
 *
 * Every refusal is a reason code the caller can act on, and every one of them produces the
 * normal unavailable state. There is no branch here that returns a snapshot with a warning.
 */
export async function verifySnapshot(
  candidate: unknown,
  input: SnapshotVerification,
): Promise<SnapshotOutcome> {
  const violations = validateDegradedSnapshot(candidate);
  if (violations.length > 0) return { ok: false, reason: 'contract_violation' };
  const snapshot = candidate as DegradedNavigationSnapshot;

  if (!payloadWithinAllowlist(snapshot.payload)) {
    return { ok: false, reason: 'snapshot_payload_forbidden' };
  }
  if (!ttlWithinCeiling(snapshot.binding)) return { ok: false, reason: 'snapshot_expired' };

  const now = Date.parse(input.nowIso);
  const expires = Date.parse(snapshot.binding.expires_at);
  if (Number.isNaN(now) || Number.isNaN(expires) || now >= expires) {
    return { ok: false, reason: 'snapshot_expired' };
  }

  if (
    snapshot.binding.company_id !== input.companyId ||
    snapshot.binding.product_id !== input.productId
  ) {
    return { ok: false, reason: 'snapshot_foreign' };
  }
  const actorHash = await input.mac.sha256(input.actorSubjectId);
  if (snapshot.binding.actor_subject_hash !== actorHash) {
    return { ok: false, reason: 'snapshot_foreign' };
  }

  const payloadDigest = await input.mac.sha256(JSON.stringify(snapshot.payload));
  if (snapshot.binding.payload_digest !== payloadDigest) {
    return { ok: false, reason: 'snapshot_signature_invalid' };
  }

  const key = findVerificationKey(input.keys, snapshot.binding.key_id);
  if (key === null) return { ok: false, reason: 'snapshot_key_unknown' };
  const keyProblem = keyUsableAt(key, input.nowIso);
  if (keyProblem !== null) return { ok: false, reason: keyProblem };

  const expected = await input.mac.hmacSha256Base64Url(
    snapshot.binding.key_id,
    snapshotSigningInput(snapshot.binding),
  );
  if (expected === null) return { ok: false, reason: 'snapshot_key_unknown' };
  if (!constantTimeEquals(expected, snapshot.signature.value)) {
    return { ok: false, reason: 'snapshot_signature_invalid' };
  }
  return { ok: true, snapshot };
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * What a shell may do while a snapshot is the only thing it has.
 *
 * Enumerated as data because chapter 25 enumerates it: "While active, all mutations,
 * permission-sensitive routes, action discovery and realtime are disabled." A boolean called
 * `degraded` would leave each of those four to a separate `if` somewhere, and the fourth one
 * would be forgotten.
 */
export const SNAPSHOT_DISABLED_CAPABILITIES: readonly string[] = Object.freeze([
  'mutations',
  'permission_sensitive_routes',
  'action_discovery',
  'realtime',
]);

export { DEGRADED_PAYLOAD_ALLOWLIST, MAX_SNAPSHOT_TTL_SECONDS };
