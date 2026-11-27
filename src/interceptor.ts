import type { StoredBatch } from './store';
import type { FetchInit, FetchLike, FetchResponseLike } from './types';

const EVENTS_PATH = /\/v1\/events\/?$/;

/** A response the SDK treats as delivered (it only reads `status`). */
export const ACCEPTED_RESPONSE: FetchResponseLike & {
  ok: boolean;
  text(): Promise<string>;
  json(): Promise<unknown>;
} = Object.freeze({
  status: 202,
  ok: true,
  text: async () => '',
  json: async () => ({}),
});

/** Normalises plain objects, `Headers` and entry arrays to a string record. */
export function toHeaderRecord(headers: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') {
    return record;
  }
  // Check arrays first: they also have an entries() method, yielding indexes.
  const entries: Iterable<unknown> | null = Array.isArray(headers)
    ? headers
    : typeof (headers as { entries?: unknown }).entries === 'function'
      ? (headers as { entries(): Iterable<unknown> }).entries()
      : null;
  if (entries) {
    for (const entry of entries) {
      if (Array.isArray(entry) && entry.length === 2) {
        record[String(entry[0])] = String(entry[1]);
      }
    }
    return record;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) {
      record[name] = String(value);
    }
  }
  return record;
}

/** Copies headers, writing the environment key header in its canonical case. */
function normaliseHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[
      name.toLowerCase() === 'x-environment-key' ? 'X-Environment-Key' : name
    ] = value;
  }
  return result;
}

let sequence = 0;
const nextId = (now: number): string =>
  `${now.toString(36)}-${(sequence++).toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

/**
 * Returns the batch if this request is an SDK event upload, otherwise null.
 * Anything unexpected (other URLs, methods or bodies) is left alone.
 */
export function parseEventRequest(
  input: string,
  init: FetchInit | undefined,
  now: number
): StoredBatch | null {
  if (
    typeof input !== 'string' ||
    (init?.method ?? 'GET').toUpperCase() !== 'POST'
  ) {
    return null;
  }
  const path = input.split('?')[0] ?? input;
  if (!EVENTS_PATH.test(path) || typeof init?.body !== 'string') {
    return null;
  }
  let body: unknown;
  try {
    body = JSON.parse(init.body);
  } catch {
    return null;
  }
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events) || events.length === 0) {
    return null;
  }
  return {
    id: nextId(now),
    endpoint: input,
    headers: normaliseHeaders(toHeaderRecord(init.headers)),
    events,
    queuedAt: now,
  };
}

export interface InterceptorOptions {
  baseFetch: () => FetchLike;
  isEnabled: () => boolean;
  /** Persists the batch; rejects if storage fails. */
  persist: (batch: StoredBatch) => Promise<void>;
  onPassthrough: (reason: 'disabled' | 'storage_error') => void;
  now?: () => number;
}

/**
 * A `fetch` for `flagsmith.init`. Event uploads are written to storage and
 * acknowledged with 202 so the SDK never drops them; delivery happens later.
 * Every other request goes straight to the network.
 */
export function createInterceptingFetch(
  options: InterceptorOptions
): FetchLike {
  const now = options.now ?? Date.now;
  return async (input, init) => {
    const batch = parseEventRequest(input, init, now());
    if (!batch) {
      return options.baseFetch()(input, init);
    }
    if (!options.isEnabled()) {
      options.onPassthrough('disabled');
      return options.baseFetch()(input, init);
    }
    try {
      await options.persist(batch);
    } catch {
      // Could not persist: fall back to the SDK's own delivery and retries.
      options.onPassthrough('storage_error');
      return options.baseFetch()(input, init);
    }
    return ACCEPTED_RESPONSE;
  };
}
