/**
 * Minimal storage contract. `@react-native-async-storage/async-storage`
 * satisfies it, as does any key-value store with the same async methods.
 */
export interface StorageAdapter {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem?(key: string): Promise<void>;
}

/** The subset of `RequestInit` the Flagsmith SDK passes to `fetch`. */
export interface FetchInit {
  method?: string;
  headers?: unknown;
  body?: unknown;
  signal?: unknown;
}

/** The subset of `Response` this package reads. */
export interface FetchResponseLike {
  status: number;
}

export type FetchLike = (
  input: string,
  init?: FetchInit
) => Promise<FetchResponseLike>;

/**
 * Anything with the SDK's `flushEvents()` method, such as the `flagsmith`
 * instance. `trackEvent` and `getExperimentFlag`, when present, are what
 * write-through watches.
 */
export interface FlushableClient {
  flushEvents(): Promise<void>;
  trackEvent?: (...args: never[]) => unknown;
  getExperimentFlag?: (...args: never[]) => unknown;
}

export type DropReason =
  'expired' | 'rejected' | 'unauthorised' | 'queue_full' | 'too_large';

export type PassthroughReason = 'disabled' | 'storage_error';

/** Emitted to `subscribe` listeners and `onEvent`, for logging and debug UIs. */
export type DurableEventsEvent =
  | { type: 'queued'; events: number; queuedEvents: number }
  | { type: 'delivered'; events: number; status: number }
  | {
      type: 'retry_scheduled';
      delayMs: number;
      attempt: number;
      reason: string;
    }
  | { type: 'dropped'; events: number; reason: DropReason; status?: number }
  | { type: 'passthrough'; reason: PassthroughReason };

export interface RetryOptions {
  /** First retry delay. Defaults to 2 seconds. */
  initialDelayMs?: number;
  /** Upper bound for the exponential backoff. Defaults to 5 minutes. */
  maxDelayMs?: number;
}

export interface DurableEventsOptions {
  /** Where queued batches are persisted, for example AsyncStorage. */
  storage: StorageAdapter;
  /** Network `fetch` used for flags and for delivering events. Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Start persisting events immediately. Defaults to `true`. */
  enabled?: boolean;
  /** Storage key for the queue. Change it only to run several isolated queues. */
  storageKey?: string;
  /** Oldest events are dropped beyond this many queued events. Defaults to 5000. */
  maxQueuedEvents?: number;
  /** Events older than this are dropped instead of sent. Defaults to just under the server's 10-day limit. */
  maxEventAgeMs?: number;
  /** Most events sent in one request. Defaults to 500. */
  maxEventsPerRequest?: number;
  /** Largest request body in bytes. Defaults to 1 MiB; the server rejects batches over 2 MiB. */
  maxRequestBytes?: number;
  /** Abort a delivery request after this long. Defaults to 10 seconds. */
  requestTimeoutMs?: number;
  retry?: RetryOptions;
  /** Called for every lifecycle event; same payload as `subscribe`. */
  onEvent?: (event: DurableEventsEvent) => void;
}
