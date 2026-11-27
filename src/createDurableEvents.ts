import { Deliverer } from './delivery';
import { createInterceptingFetch } from './interceptor';
import { defaultConnectivity } from './appState';
import {
  watchAppState,
  watchConnectivity,
  type AppStateLike,
  type NetInfoLike,
} from './lifecycle';
import { countEvents, QueueStore } from './store';
import type {
  DurableEventsEvent,
  DurableEventsOptions,
  FetchLike,
  FlushableClient,
} from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULTS = {
  storageKey: '@subramanyarao11/flagsmith-experiments-rn/queue',
  maxQueuedEvents: 5000,
  // The server rejects events older than 10 days; leave an hour of margin.
  maxEventAgeMs: 10 * DAY_MS - 60 * 60 * 1000,
  maxEventsPerRequest: 500,
  maxRequestBytes: 1024 * 1024,
  requestTimeoutMs: 10_000,
  initialDelayMs: 2_000,
  maxDelayMs: 5 * 60 * 1000,
} as const;

export interface AttachOptions {
  /**
   * Defaults to React Native's `AppState` on iOS and Android, and to the page
   * lifecycle (`webAppState()`) in browsers. Inject one in tests.
   */
  appState?: AppStateLike;
  /**
   * Hand each event to the durable queue as soon as it is tracked, instead of
   * at the SDK's next timed flush. Wraps the client's `trackEvent` and
   * `getExperimentFlag`; events from the same moment are saved together.
   * Default `true`. Only active while durable delivery is enabled.
   */
  writeThrough?: boolean;
  /**
   * Delivers the queue as soon as connectivity returns. Pass
   * `@react-native-community/netinfo` on iOS and Android; browsers use the
   * `online` event by default.
   */
  netInfo?: NetInfoLike;
}

const WATCHED_METHODS = ['trackEvent', 'getExperimentFlag'] as const;

/**
 * Wraps the client's event methods so that every call is followed by one
 * flush on the next microtask. Returns a function that restores them.
 */
function watchTracking(
  client: FlushableClient,
  shouldFlush: () => boolean
): () => void {
  const target = client as unknown as Record<string, unknown>;
  let scheduled = false;
  const scheduleFlush = () => {
    if (scheduled || !shouldFlush()) {
      return;
    }
    scheduled = true;
    Promise.resolve().then(() => {
      scheduled = false;
      client.flushEvents().catch(() => undefined);
    });
  };
  const restorers: Array<() => void> = [];
  for (const name of WATCHED_METHODS) {
    const original = target[name];
    if (typeof original !== 'function') {
      continue;
    }
    const wrapped = function (this: unknown, ...args: unknown[]) {
      const result = (original as (...a: unknown[]) => unknown).apply(
        this ?? client,
        args
      );
      scheduleFlush();
      return result;
    };
    const ownProperty = Object.prototype.hasOwnProperty.call(target, name);
    target[name] = wrapped;
    restorers.push(() => {
      if (target[name] !== wrapped) {
        return; // replaced by someone else since; leave it
      }
      if (ownProperty) {
        target[name] = original;
      } else {
        delete target[name];
      }
    });
  }
  return () => restorers.forEach((restore) => restore());
}

export interface DurableEvents {
  /** Pass to `flagsmith.init({ fetch })`. */
  readonly fetch: FetchLike;
  /**
   * Flushes the SDK's in-memory events to storage when the app leaves the
   * foreground, delivers the queue when it returns, and starts delivering
   * anything left from a previous session. With `writeThrough` (the
   * default), also saves each event as soon as it is tracked. Returns a
   * detach function. Attach before the app keeps references to
   * `trackEvent` or `getExperimentFlag`.
   */
  attach(client: FlushableClient, options?: AttachOptions): () => void;
  /** Delivers the queue now, skipping any backoff wait. Call when the network comes back. */
  flush(): Promise<void>;
  /** When disabled, event uploads go straight to the network (stock SDK behaviour). */
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  /** Number of events waiting in storage. */
  getQueuedEventCount(): Promise<number>;
  /** Listen to queue activity. Returns an unsubscribe function. */
  subscribe(listener: (event: DurableEventsEvent) => void): () => void;
  /** Stops timers and listeners. Queued events stay in storage for next time. */
  dispose(): void;
}

const resolveGlobalFetch = (): FetchLike => {
  const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
  if (typeof globalFetch !== 'function') {
    throw new Error(
      'flagsmith-experiments-rn: no global fetch; pass one with createDurableEvents({ fetch })'
    );
  }
  return globalFetch.bind(globalThis);
};

/**
 * Makes Flagsmith experiment events survive app kills, backgrounding and
 * offline sessions by persisting every batch before acknowledging it to the
 * SDK, then delivering the queue with retries.
 *
 * @example
 * const durable = createDurableEvents({ storage: AsyncStorage });
 * await flagsmith.init({
 *   environmentID,
 *   enableEvents: true,
 *   fetch: durable.fetch,
 *   eventProcessorConfig: { flushInterval: 1000 },
 * });
 * durable.attach(flagsmith);
 */
export function createDurableEvents(
  options: DurableEventsOptions
): DurableEvents {
  if (!options?.storage) {
    throw new Error(
      'flagsmith-experiments-rn: createDurableEvents needs a storage adapter, for example AsyncStorage'
    );
  }
  const listeners = new Set<(event: DurableEventsEvent) => void>();
  const emit = (event: DurableEventsEvent) => {
    options.onEvent?.(event);
    for (const listener of listeners) {
      listener(event);
    }
  };

  const network = (): FetchLike => options.fetch ?? resolveGlobalFetch();
  const store = new QueueStore(
    options.storage,
    options.storageKey ?? DEFAULTS.storageKey,
    options.maxQueuedEvents ?? DEFAULTS.maxQueuedEvents
  );
  const deliverer = new Deliverer({
    store,
    fetch: (input, init) => network()(input, init),
    emit,
    maxEventAgeMs: options.maxEventAgeMs ?? DEFAULTS.maxEventAgeMs,
    maxEventsPerRequest:
      options.maxEventsPerRequest ?? DEFAULTS.maxEventsPerRequest,
    maxRequestBytes: options.maxRequestBytes ?? DEFAULTS.maxRequestBytes,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULTS.requestTimeoutMs,
    initialDelayMs: options.retry?.initialDelayMs ?? DEFAULTS.initialDelayMs,
    maxDelayMs: options.retry?.maxDelayMs ?? DEFAULTS.maxDelayMs,
  });

  let enabled = options.enabled ?? true;
  let disposed = false;
  const detachers = new Set<() => void>();

  const fetch = createInterceptingFetch({
    baseFetch: network,
    isEnabled: () => enabled && !disposed,
    persist: async (batch) => {
      const { dropped, queued } = await store.append(batch);
      if (dropped > 0) {
        emit({ type: 'dropped', events: dropped, reason: 'queue_full' });
      }
      emit({
        type: 'queued',
        events: batch.events.length,
        queuedEvents: queued,
      });
      deliverer.deliver();
    },
    onPassthrough: (reason) => emit({ type: 'passthrough', reason }),
  });

  return {
    fetch,
    attach(client, attachOptions = {}) {
      const stop = watchAppState(
        {
          onBackground: () => {
            // Routes the SDK's buffer through `fetch`, i.e. into storage.
            client
              .flushEvents()
              .catch(() => undefined)
              .then(() => deliverer.deliver({ force: true }));
          },
          onForeground: () => {
            deliverer.deliver({ force: true });
          },
        },
        attachOptions.appState
      );
      const unwatch =
        attachOptions.writeThrough === false
          ? () => undefined
          : watchTracking(client, () => enabled && !disposed);
      const connectivity = attachOptions.netInfo ?? defaultConnectivity();
      const unwatchNetwork = connectivity
        ? watchConnectivity(connectivity, () =>
            deliverer.deliver({ force: true })
          )
        : () => undefined;
      const detach = () => {
        stop();
        unwatch();
        unwatchNetwork();
      };
      detachers.add(detach);
      deliverer.deliver({ force: true });
      return () => {
        detach();
        detachers.delete(detach);
      };
    },
    flush: () => deliverer.deliver({ force: true }),
    setEnabled(next) {
      enabled = next;
    },
    isEnabled: () => enabled,
    getQueuedEventCount: async () => countEvents(await store.read()),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      deliverer.stop();
      for (const detach of detachers) {
        detach();
      }
      detachers.clear();
      listeners.clear();
    },
  };
}
