import type { IFlagsmithResponse } from '@flagsmith/react-native';
import type { FetchInit, FetchLike, StorageAdapter } from '../types';

/** In-memory AsyncStorage stand-in that survives "app restarts" in a test. */
export class MemoryStorage implements StorageAdapter {
  readonly data = new Map<string, string>();
  failWrites = false;
  writes = 0;

  async getItem(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    if (this.failWrites) {
      throw new Error('disk full');
    }
    this.writes += 1;
    this.data.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.data.delete(key);
  }
}

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  /** Status the fake server answered with. */
  status?: number;
}

type Responder = (request: RecordedRequest) => number | Error;

/**
 * A fake network. `respond` decides each events request's outcome: a status
 * code, or an Error to simulate being offline. Flag requests get an empty
 * flags list by default so the real SDK can initialise.
 */
export function createFakeNetwork(
  respond: Responder = () => 202,
  identityFlags: NonNullable<IFlagsmithResponse['flags']> = []
) {
  const eventRequests: RecordedRequest[] = [];
  let responder = respond;

  const fetch: FetchLike & jest.Mock = jest.fn(
    async (url: string, init?: FetchInit) => {
      const request: RecordedRequest = {
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      };
      if (/\/v1\/events\/?$/.test(url)) {
        const outcome = responder(request);
        if (outcome instanceof Error) {
          throw outcome;
        }
        eventRequests.push({ ...request, status: outcome });
        return { status: outcome };
      }
      const payload = url.includes('/identities/')
        ? { flags: identityFlags, traits: [] }
        : [];
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      };
    }
  );

  return {
    fetch,
    eventRequests,
    /** All events the server accepted (2xx), in order. */
    deliveredEvents: () =>
      eventRequests
        .filter((request) => request.status! >= 200 && request.status! < 300)
        .flatMap((request) => (request.body as { events: unknown[] }).events),
    setResponder(next: Responder) {
      responder = next;
    },
  };
}

export const offline: Responder = () => new TypeError('Network request failed');

/** Lets pending promise chains settle. */
export const settle = async (rounds = 5) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

export const sdkEvent = (event: string, timestamp = Date.now()) => ({
  event,
  feature_name: null,
  identifier: 'user_1',
  value: null,
  traits: null,
  metadata: null,
  timestamp,
});

export const EVENTS_URL = 'https://flagsmith.example.test/api/v1/events';

export const eventsInit = (events: unknown[], key = 'env_key'): FetchInit => ({
  method: 'POST',
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Environment-Key': key,
  },
  body: JSON.stringify({ events }),
});
