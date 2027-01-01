// @ottili/foundation-client — subpath "."
//
// The generated-SDK-backed Foundation client: transport, bootstrap, preferences, the degraded
// snapshot and the realtime channel. Not a universal domain client — a provider's own SDK stays
// the way to reach that provider's API, and this package composes `@ottili/sdk-runtime` exactly
// as one of those SDKs would.

export const FOUNDATION_PACKAGE_ID = '@ottili/foundation-client' as const;
export const FOUNDATION_PACKAGE_VERSION = '3.0.0-alpha.1' as const;
export const FOUNDATION_RUNTIME_SUPPORT = ['B', 'N', 'S', 'T'] as const;
export const MODULE_ID = 'ottili.foundation.client/index' as const;

export {
  FoundationTransport,
  ScopeRegistry,
  scopeOf,
  uploadBlob,
  UploadUnsupportedError,
} from './transport.js';
export type {
  FoundationCallOptions,
  FoundationTransportOptions,
  RequestScope,
  UploadOptions,
  UploadResult,
} from './transport.js';
export { FOUNDATION_CONTRACT_ID, FOUNDATION_CONTRACT_VERSION } from './transport.js';

export {
  FOUNDATION_OPERATIONS,
  GET_BOOTSTRAP,
  GET_DEGRADED_KEYS,
  GET_PREFERENCES,
  PATCH_PREFERENCES,
  SNAPSHOT_DISABLED_CAPABILITIES,
  loadBootstrap,
  loadPreferences,
  savePreferences,
  snapshotSigningInput,
  verifySnapshot,
} from './bootstrap.js';
export type {
  BootstrapOutcome,
  BootstrapRequest,
  MacPort,
  SnapshotOutcome,
  SnapshotVerification,
} from './bootstrap.js';

export {
  EVENT_REVISION_KEYS,
  FoundationStream,
  MAX_RECONNECTS_BEFORE_POLLING,
  RevisionLedger,
  reconnectDelayMs,
  revisionKeysFor,
} from './streaming.js';
export type {
  FrameOutcome,
  RevisionEntry,
  RevisionStatus,
  StreamOptions,
  StreamPorts,
  StreamState,
  StreamStatus,
} from './streaming.js';
