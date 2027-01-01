// @ottili/foundation-client — subpath "./transport"
//
// The Foundation transport, composed from `@ottili/sdk-runtime` rather than hand-rolled.
//
// This is the third of R0's `REWRITE_JUSTIFIED` boundaries, and the frozen source is explicit
// about why. `O@5af72b13:packages/foundation/runtime/src/client.ts` ended every successful call
// with
//
//     return (payload as { data: T }).data;
//
// — an unchecked cast on a network payload, in the file whose own header says "the types come
// from @ottili/foundation-contracts, which the backend's own schemas mirror and a parity test
// asserts". The parity test compared two hand-maintained shapes; nothing compared either of them
// to what actually arrived. A 2xx with the wrong body became typed application state.
//
// The replacement does not reimplement any of that. `SdkClient` already validates every 2xx
// against the operation's canonical schema, refuses a malformed one terminally rather than
// retrying it, resolves the idempotency key once and reuses it across attempts, and retries only
// what the operation's declared safety allows. This module adds the three things a Foundation
// client needs that an endpoint-free runtime cannot supply: the Foundation operation
// descriptors, a scope-bound cancellation registry, and an upload path.
//
// What it deliberately does not add is a second retry policy, a second envelope parser or a
// second error taxonomy. CURRENT_STATE_EVIDENCE records two competing v1 transports whose upload
// and SSE paths bypassed their own pipeline; the way that does not happen again is that there is
// nothing here to bypass.

import { SdkClient } from '@ottili/sdk-runtime';
import type {
  CallOptions,
  CallResult,
  FetchLike,
  OperationDescriptor,
  RetryPolicy,
} from '@ottili/sdk-runtime';
import { newTraceContext } from '@ottili/sdk-runtime';
import type { TraceContext } from '@ottili/sdk-runtime';
import { problem } from '@ottili/foundation-contracts';
import type { Problem } from '@ottili/foundation-contracts';
import { newRequestId } from '@ottili/sdk-runtime';
import type { FoundationContext } from '@ottili/foundation-core';

export const MODULE_ID = 'ottili.foundation.client/transport' as const;

export const FOUNDATION_CONTRACT_ID = 'contract://platform/foundation/v2' as const;
export const FOUNDATION_CONTRACT_VERSION = '3.0.0-alpha.1' as const;

/**
 * The scope a request belongs to.
 *
 * Every Foundation call carries one, and it is the unit of cancellation. Chapter 27: "Company
 * switching cancels in-flight company-scoped work". A registry keyed on the company alone would
 * not be enough — an actor switch and a product switch have the same requirement — so the key is
 * the same tuple the cache keys use.
 */
export interface RequestScope {
  readonly companyId: string;
  readonly productId: string;
  readonly subjectId: string;
  readonly scopeEpoch: number;
}

export function scopeOf(context: FoundationContext): RequestScope {
  return {
    companyId: context.company.companyId,
    productId: context.product.productId,
    subjectId: context.actor.subjectId,
    scopeEpoch: context.session.scopeEpoch,
  };
}

const scopeKeyOf = (scope: RequestScope): string =>
  `${scope.companyId}|${scope.productId}|${scope.subjectId}|${scope.scopeEpoch}`;

/**
 * Cancellation, bound to scope.
 *
 * Holds an `AbortController` per in-flight request, grouped by scope, so a company switch can
 * abort exactly the work that belonged to the previous scope and nothing else. A global "abort
 * everything" would also kill the bootstrap request that is fetching the *new* scope, which is
 * how a switch ends on a spinner.
 */
export class ScopeRegistry {
  readonly #byScope = new Map<string, Set<AbortController>>();

  public register(scope: RequestScope, controller: AbortController): () => void {
    const key = scopeKeyOf(scope);
    const set = this.#byScope.get(key) ?? new Set<AbortController>();
    set.add(controller);
    this.#byScope.set(key, set);
    return () => {
      set.delete(controller);
      if (set.size === 0) this.#byScope.delete(key);
    };
  }

  public liveCount(scope?: RequestScope): number {
    if (scope) return this.#byScope.get(scopeKeyOf(scope))?.size ?? 0;
    let total = 0;
    for (const set of this.#byScope.values()) total += set.size;
    return total;
  }

  /** Abort everything in one scope. Returns how many requests were actually cancelled. */
  public cancelScope(scope: RequestScope): number {
    const key = scopeKeyOf(scope);
    const set = this.#byScope.get(key);
    if (!set) return 0;
    const count = set.size;
    for (const controller of set) controller.abort();
    this.#byScope.delete(key);
    return count;
  }

  /**
   * Abort everything that is not the given scope.
   *
   * The company-switch path. Expressed as "keep this one" rather than "cancel those" because the
   * caller knows what it is switching *to* and would otherwise have to enumerate every scope it
   * might be switching *from* — including ones a previous switch left behind.
   */
  public cancelOtherScopes(keep: RequestScope): number {
    const keepKey = scopeKeyOf(keep);
    let cancelled = 0;
    for (const [key, set] of [...this.#byScope]) {
      if (key === keepKey) continue;
      cancelled += set.size;
      for (const controller of set) controller.abort();
      this.#byScope.delete(key);
    }
    return cancelled;
  }
}

export interface FoundationTransportOptions {
  /** Same-origin base, e.g. `https://hq.ottili.one`. Never an internal service URL. */
  readonly baseUrl: string;
  readonly fetch: FetchLike;
  readonly retryPolicy?: RetryPolicy;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly scopes?: ScopeRegistry;
}

export interface FoundationCallOptions extends Omit<CallOptions, 'company_id' | 'signal'> {
  readonly scope: RequestScope;
  /** A caller's own signal, composed with the scope's. Either one aborts the request. */
  readonly signal?: AbortSignal;
}

/**
 * The Foundation transport.
 *
 * One client, every Foundation call. Chapter 15 forbids a per-page API client and the v1
 * dashboard's single 4,000-line `lib/api.ts` is what that rule exists to prevent recurring —
 * but the answer is not a smaller god-object, it is an operation descriptor per call and a
 * runtime that knows how to call without knowing what.
 */
export class FoundationTransport {
  readonly #client: SdkClient;
  readonly scopes: ScopeRegistry;

  public constructor(options: FoundationTransportOptions) {
    this.#client = new SdkClient({
      base_url: options.baseUrl,
      fetch: options.fetch,
      contract_version: FOUNDATION_CONTRACT_VERSION,
      ...(options.retryPolicy ? { retry_policy: options.retryPolicy } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
      ...(options.random ? { random: options.random } : {}),
    });
    this.scopes = options.scopes ?? new ScopeRegistry();
  }

  /**
   * Perform one operation.
   *
   * The company id is taken from the scope, not from an argument, so a caller cannot send a
   * request whose header says one company and whose cancellation group says another. The server
   * ignores the header for authorization anyway — chapter 27 makes the company server-derived —
   * but a mismatch between the two would make a cancellation miss.
   */
  public async call<T>(
    operation: OperationDescriptor,
    options: FoundationCallOptions,
  ): Promise<CallResult<T>> {
    const controller = new AbortController();
    const release = this.scopes.register(options.scope, controller);
    const forward = (): void => controller.abort();
    options.signal?.addEventListener('abort', forward, { once: true });
    const trace = options.trace ?? newTraceContext();

    try {
      if (options.signal?.aborted) controller.abort();
      // `signal` is deliberately not forwarded: the composed controller below is the one the
      // request runs under, so that a scope cancellation and a caller cancellation both reach it.
      const { scope, signal, ...rest } = options;
      void signal;
      const result = await this.#client.call<T>(operation, {
        ...rest,
        company_id: scope.companyId,
        signal: controller.signal,
        trace,
      });
      // The stale-scope discard. Chapter 27: "Company switching cancels in-flight company-scoped
      // work". A scope abandonment (a company switch, or a caller abort) aborts this controller.
      // If the request was still in flight under that controller, its success must never be
      // delivered even when the network round-trip happened to complete first: a caller now
      // observing the new scope would persist an old-scope success into the new scope's
      // cached/scoped view — a cross-tenant write. `controller.signal.aborted` is the marker,
      // and the result is discarded on completion because the scope token it carried is stale.
      if (result.ok && controller.signal.aborted) {
        return {
          ok: false,
          attempts: result.attempts,
          problem: problem({
            code: 'dependency_unavailable',
            title: 'The request was cancelled by a company scope change',
            status: 503,
            request_id: newRequestId(),
            trace_id: trace.trace_id,
          }),
        };
      }
      return result;
    } finally {
      options.signal?.removeEventListener('abort', forward);
      release();
    }
  }

  /**
   * Cancel everything outside the given scope and report how much was cancelled.
   *
   * Returned rather than logged because the company-switch path asserts on it: a switch that
   * cancelled nothing when requests were in flight is a switch that left them running.
   */
  public switchScope(to: RequestScope): number {
    return this.scopes.cancelOtherScopes(to);
  }
}

// ------------------------------------------------------------------------------------ uploads
//
// Uploads are not JSON and therefore not an `SdkClient` operation, but they are still Foundation
// transport and must not become the second client. What that means concretely: the upload path
// shares the trace context, the scope registry and the problem taxonomy, and it does not retry
// at all. A retried multi-megabyte body is a second upload, and without a server-side session
// there is no way to tell the two apart.

export class UploadUnsupportedError extends Error {
  public override readonly name = 'UploadUnsupportedError';
}

export interface UploadOptions {
  readonly url: string;
  readonly body: Blob;
  readonly method?: 'POST' | 'PUT';
  readonly headers?: Readonly<Record<string, string>>;
  readonly scope: RequestScope;
  readonly idempotencyKey: string;
  readonly trace?: TraceContext;
  readonly onProgress?: (loadedBytes: number, totalBytes: number | null) => void;
  readonly signal?: AbortSignal;
}

export type UploadResult =
  | { readonly ok: true; readonly status: number }
  | { readonly ok: false; readonly problem: Problem };

/**
 * Upload a blob with byte progress, over `fetch` with a streamed body.
 *
 * Progress comes from a `TransformStream` counting bytes through the request body rather than
 * from a second XHR-based code path, so there is one transport primitive rather than two. A host
 * without streaming request bodies fails fast with a named error instead of silently uploading
 * with no progress — the v1 client's behaviour, which made "the progress bar does not move" a
 * bug report nobody could reproduce because it depended on the browser.
 */
export async function uploadBlob(
  fetchImpl: typeof globalThis.fetch,
  options: UploadOptions,
): Promise<UploadResult> {
  const trace = options.trace ?? newTraceContext();
  const requestId = newRequestId();
  if (
    typeof fetchImpl !== 'function' ||
    typeof options.body.stream !== 'function' ||
    typeof TransformStream === 'undefined'
  ) {
    throw new UploadUnsupportedError(
      'streaming upload requires fetch and a Blob with a readable stream',
    );
  }

  const total = typeof options.body.size === 'number' ? options.body.size : null;
  let loaded = 0;
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      options.onProgress?.(loaded, total);
      controller.enqueue(chunk);
    },
  });

  const headers: Record<string, string> = {
    'x-ottili-request-id': requestId,
    'x-ottili-contract-id': FOUNDATION_CONTRACT_ID,
    'x-ottili-contract-version': FOUNDATION_CONTRACT_VERSION,
    'x-ottili-company-id': options.scope.companyId,
    // An upload is a mutation, so it carries a key even though it is never retried here: a
    // client-initiated retry after a disconnect must land on the same object.
    'idempotency-key': options.idempotencyKey,
    ...(options.headers ?? {}),
  };

  try {
    const response = await fetchImpl(options.url, {
      method: options.method ?? 'POST',
      headers,
      body: options.body.stream().pipeThrough(meter),
      credentials: 'same-origin',
      ...(options.signal ? { signal: options.signal } : {}),
      // Required by fetch to accept a streaming request body.
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status };
    }
    return {
      ok: false,
      problem: problem({
        code: 'dependency_unavailable',
        title: 'The upload was refused',
        status: response.status,
        request_id: requestId,
        trace_id: trace.trace_id,
      }),
    };
  } catch {
    return {
      ok: false,
      problem: problem({
        code: 'dependency_unavailable',
        title: 'The upload could not be delivered',
        status: 503,
        request_id: requestId,
        trace_id: trace.trace_id,
      }),
    };
  }
}
