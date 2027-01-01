// @ottili/foundation-client — subpath "./streaming"
//
// The realtime channel: event-id resume, bounded replay, duplicate and out-of-order detection,
// retention gaps and the poll fallback.
//
// `O@5af72b13:packages/foundation/unified-api-client/src/sse.ts` was forty lines around
// `EventSource` with no resume at all — no `Last-Event-ID`, no sequence, no way to notice a gap.
// Its sibling `core/src/event-stream.ts` had the right idea and no transport: it tracked
// revisions and knew that "a reconnect is not proof that nothing was missed", but nothing ever
// told it that a reconnect had happened.
//
// This module is the two halves joined, with the rule from that file kept intact:
//
//   An event does not update state. It marks a revision stale. The value stays visible and
//   stays labelled stale until a real fetch confirms it.
//
// That is chapter 37's "an event is never the only durable authority" made mechanical. An event
// carries a subject reference and a revision, never the record, so a subscriber that acted on
// the payload would be acting on data it was never authorised to fetch.

import { validateFoundationStreamEvent } from '@ottili/foundation-contracts/bootstrap';
import type {
  FoundationStreamEvent,
  FoundationStreamResumeDecision,
} from '@ottili/foundation-contracts/bootstrap';
import type { RequestScope } from './transport.js';

export const MODULE_ID = 'ottili.foundation.client/streaming' as const;

// ------------------------------------------------------------------------------- the ledger

export type RevisionStatus = 'fresh' | 'stale' | 'unknown';

export interface RevisionEntry {
  readonly key: string;
  readonly revision: string | null;
  readonly status: RevisionStatus;
  readonly staleReason: 'event' | 'gap' | 'revision_changed' | null;
}

/**
 * What this client last actually fetched, per surface.
 *
 * Deliberately not a cache: it stores no payloads at all, only "which version of this did I last
 * fetch". A ledger that also held the data would tempt a caller into serving from it, and a
 * stale entry would become a stale render instead of a refetch.
 */
export class RevisionLedger {
  readonly #entries = new Map<string, RevisionEntry>();

  /** Records a revision returned by a real fetch. The only path to `fresh`. */
  public confirmFresh(key: string, revision: string): void {
    this.#entries.set(key, { key, revision, status: 'fresh', staleReason: null });
  }

  public markStale(key: string, reason: RevisionEntry['staleReason'] = 'event'): void {
    const existing = this.#entries.get(key);
    this.#entries.set(key, {
      key,
      revision: existing?.revision ?? null,
      status: 'stale',
      staleReason: reason,
    });
  }

  public get(key: string): RevisionEntry {
    return this.#entries.get(key) ?? { key, revision: null, status: 'unknown', staleReason: null };
  }

  public isStale(key: string): boolean {
    return this.get(key).status === 'stale';
  }

  public stale(): readonly RevisionEntry[] {
    return [...this.#entries.values()].filter((entry) => entry.status === 'stale');
  }

  /**
   * Compare held revisions against freshly fetched ones and mark whatever moved.
   *
   * A key the client does not hold is not reported: it was never rendered, so it cannot be
   * showing anything stale. Reporting it would make every reconnect look like a large change.
   */
  public reconcile(fresh: Readonly<Record<string, string>>): readonly string[] {
    const changed: string[] = [];
    for (const [key, revision] of Object.entries(fresh)) {
      const held = this.#entries.get(key);
      if (!held) continue;
      if (held.revision === revision && held.status === 'fresh') continue;
      this.markStale(
        key,
        held.revision === revision ? (held.staleReason ?? 'gap') : 'revision_changed',
      );
      changed.push(key);
    }
    return changed;
  }

  public clear(): void {
    this.#entries.clear();
  }
}

/** Which surfaces an event type invalidates. Data, so three copies cannot disagree. */
export const EVENT_REVISION_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'foundation.customization.published': ['customization', 'navigation'],
  'foundation.navigation.updated': ['navigation'],
  'foundation.settings.updated': ['settings'],
  'foundation.translations.published': ['translations'],
  'platform.company.context_changed': ['navigation', 'settings', 'customization'],
  'platform.policy.revised': ['permissions', 'navigation'],
  'platform.entitlements.changed': ['entitlements', 'navigation'],
  'platform.product.grant_changed': ['entitlements', 'navigation'],
});

export function revisionKeysFor(eventType: string): readonly string[] {
  return EVENT_REVISION_KEYS[eventType] ?? [];
}

// ------------------------------------------------------------------------------- the stream

export type StreamState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'polling' | 'closed';

export interface StreamStatus {
  readonly state: StreamState;
  readonly lastEventId: string | null;
  readonly lastSequence: number;
  readonly reconnectAttempt: number;
  readonly scopeEpoch: number;
  /**
   * True until a reconcile has actually compared revisions.
   *
   * Set by a reconnect that could not resume. A client that simply resumed rendering after the
   * socket came back would be asserting it missed nothing, which it cannot know.
   */
  readonly resyncRequired: boolean;
}

export type FrameOutcome =
  | { readonly kind: 'applied'; readonly staleKeys: readonly string[] }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'out_of_order'; readonly expected: number; readonly received: number }
  | { readonly kind: 'foreign_scope' }
  | { readonly kind: 'contract_violation' };

export interface StreamPorts {
  /** Opens the transport. Returns a close function. */
  connect(input: {
    readonly url: string;
    readonly lastEventId: string | null;
    readonly onFrame: (raw: unknown) => void;
    readonly onOpen: (decision: FoundationStreamResumeDecision) => void;
    readonly onError: () => void;
  }): () => void;
  /** The poll fallback. Returns the frames since a sequence, oldest first. */
  poll(input: {
    readonly sinceSequence: number;
    readonly signal?: AbortSignal;
  }): Promise<readonly unknown[]>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/**
 * How many consecutive reconnects before the client stops trying to stream and polls instead.
 *
 * Three. Past that the failure is not a blip, and continuing to reconnect means every open tab
 * hammers a service that is already unhealthy while showing the user nothing. Polling at the
 * degraded interval is slower and honest.
 */
export const MAX_RECONNECTS_BEFORE_POLLING = 3;

/** Backoff between reconnects, capped, so a long outage does not become a retry storm. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt - 1));
}

export interface StreamOptions {
  readonly url: string;
  readonly scope: RequestScope;
  readonly ports: StreamPorts;
  readonly ledger?: RevisionLedger;
  readonly pollIntervalMs?: number;
  readonly onStatus?: (status: StreamStatus) => void;
  readonly onResyncRequired?: (keys: readonly string[], reason: string) => void;
}

/**
 * The Foundation realtime client.
 *
 * Holds no application state and adopts no event payload. Its entire output is a status and a
 * set of surface keys the caller must refetch.
 */
export class FoundationStream {
  readonly ledger: RevisionLedger;
  readonly #options: StreamOptions;
  #status: StreamStatus;
  #close: (() => void) | null = null;
  #timer: unknown = null;
  #everConnected = false;

  public constructor(options: StreamOptions) {
    this.#options = options;
    this.ledger = options.ledger ?? new RevisionLedger();
    this.#status = {
      state: 'idle',
      lastEventId: null,
      lastSequence: 0,
      reconnectAttempt: 0,
      scopeEpoch: options.scope.scopeEpoch,
      resyncRequired: false,
    };
  }

  public status(): StreamStatus {
    return this.#status;
  }

  #setStatus(patch: Partial<StreamStatus>): void {
    this.#status = { ...this.#status, ...patch };
    this.#options.onStatus?.(this.#status);
  }

  public open(): void {
    if (this.#status.state === 'open' || this.#status.state === 'connecting') return;
    this.#setStatus({ state: 'connecting' });
    this.#close = this.#options.ports.connect({
      url: this.#options.url,
      lastEventId: this.#status.lastEventId,
      onFrame: (raw) => {
        this.acceptFrame(raw);
      },
      onOpen: (decision) => {
        this.#onOpen(decision);
      },
      onError: () => {
        this.#onError();
      },
    });
  }

  /**
   * The server answered a resume attempt.
   *
   * Four outcomes, and only one of them means "carry on". `retention_gap` is the one that
   * matters: the server kept fewer events than the client missed, so the size of the gap is
   * unknown and nothing the client holds is provably current. `scope_changed` is a company
   * switch that happened elsewhere, and it invalidates the stream rather than the ledger.
   */
  #onOpen(decision: FoundationStreamResumeDecision): void {
    const first = !this.#everConnected;
    this.#everConnected = true;

    if (decision.scope_epoch !== this.#options.scope.scopeEpoch) {
      this.close();
      this.#setStatus({ state: 'closed', resyncRequired: true });
      this.#options.onResyncRequired?.([], 'stream_scope_changed');
      return;
    }

    switch (decision.outcome) {
      case 'resumed':
        this.#setStatus({
          state: 'open',
          reconnectAttempt: 0,
          resyncRequired: false,
          lastSequence: Math.max(this.#status.lastSequence, decision.next_sequence - 1),
        });
        return;
      case 'retention_gap':
      case 'unavailable':
        this.#setStatus({ state: 'open', reconnectAttempt: 0, resyncRequired: !first });
        if (!first) {
          // Everything held is suspect, not merely the entries already marked, so the caller is
          // told to compare its whole revision set rather than to refetch a list.
          this.#options.onResyncRequired?.(
            this.ledger.stale().map((e) => e.key),
            decision.outcome === 'retention_gap'
              ? 'stream_retention_gap'
              : 'stream_resume_unavailable',
          );
        }
        return;
      case 'scope_changed':
        this.close();
        this.#setStatus({ state: 'closed', resyncRequired: true });
        this.#options.onResyncRequired?.([], 'stream_scope_changed');
    }
  }

  /**
   * Accept one frame.
   *
   * Validated, scope-checked, then ordered. Every rejection is named, because "the badge did not
   * update" is not a diagnosable report and "1,412 out-of-order frames" is.
   */
  public acceptFrame(raw: unknown): FrameOutcome {
    if (validateFoundationStreamEvent(raw).length > 0) return { kind: 'contract_violation' };
    const event = raw as FoundationStreamEvent;

    if (
      event.company_id !== this.#options.scope.companyId ||
      event.product_id !== this.#options.scope.productId ||
      event.scope_epoch !== this.#options.scope.scopeEpoch
    ) {
      // A frame for another scope on this connection is a server-side routing fault. Dropped
      // rather than applied, and named so it is countable: a stream that leaks one tenant's
      // events to another is the failure the adversarial suite looks for.
      return { kind: 'foreign_scope' };
    }

    if (event.sequence <= this.#status.lastSequence) return { kind: 'duplicate' };
    if (event.sequence > this.#status.lastSequence + 1) {
      const expected = this.#status.lastSequence + 1;
      // A jump forward means frames were lost between two that arrived. The client cannot know
      // what was in them, so it takes the frame *and* asks for a reconcile.
      this.#setStatus({
        lastEventId: event.event_id,
        lastSequence: event.sequence,
        resyncRequired: true,
      });
      for (const key of revisionKeysFor(event.event_type)) this.ledger.markStale(key, 'gap');
      this.#options.onResyncRequired?.(
        this.ledger.stale().map((e) => e.key),
        'stream_retention_gap',
      );
      return { kind: 'out_of_order', expected, received: event.sequence };
    }

    this.#setStatus({ lastEventId: event.event_id, lastSequence: event.sequence });
    const keys = revisionKeysFor(event.event_type);
    for (const key of keys) this.ledger.markStale(key, 'event');
    return { kind: 'applied', staleKeys: keys };
  }

  #onError(): void {
    const attempt = this.#status.reconnectAttempt + 1;
    this.#close?.();
    this.#close = null;

    if (attempt > MAX_RECONNECTS_BEFORE_POLLING) {
      this.#setStatus({ state: 'polling', reconnectAttempt: attempt });
      this.#schedulePoll();
      return;
    }
    this.#setStatus({ state: 'reconnecting', reconnectAttempt: attempt });
    this.#timer = this.#options.ports.setTimer(() => {
      this.open();
    }, reconnectDelayMs(attempt));
  }

  /**
   * The poll fallback.
   *
   * Runs the same frame path as the stream, so ordering, duplicates and scope are checked
   * identically. A separate "polling parser" would be a second implementation of the rule that
   * an event never carries the record, and the second implementation is the one that forgets.
   */
  #schedulePoll(): void {
    const interval = this.#options.pollIntervalMs ?? 60_000;
    this.#timer = this.#options.ports.setTimer(() => {
      void this.pollOnce().finally(() => {
        if (this.#status.state === 'polling') this.#schedulePoll();
      });
    }, interval);
  }

  public async pollOnce(signal?: AbortSignal): Promise<readonly FrameOutcome[]> {
    const frames = await this.#options.ports.poll({
      sinceSequence: this.#status.lastSequence,
      ...(signal ? { signal } : {}),
    });
    return frames.map((frame) => this.acceptFrame(frame));
  }

  /** Compare held revisions against fresh ones. The only way out of `resyncRequired`. */
  public reconcile(fresh: Readonly<Record<string, string>>): readonly string[] {
    const changed = this.ledger.reconcile(fresh);
    this.#setStatus({ resyncRequired: false });
    return changed;
  }

  public close(): void {
    if (this.#timer !== null) this.#options.ports.clearTimer(this.#timer);
    this.#timer = null;
    this.#close?.();
    this.#close = null;
    this.#setStatus({ state: 'closed' });
  }
}
