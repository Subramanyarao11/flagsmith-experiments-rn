import { createDurableEvents } from '../createDurableEvents';
import type { DurableEventsEvent, DurableEventsOptions } from '../types';
import {
  createFakeNetwork,
  EVENTS_URL,
  eventsInit,
  MemoryStorage,
  offline,
  sdkEvent,
} from './helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

function setup(
  network = createFakeNetwork(),
  options: Partial<DurableEventsOptions> = {}
) {
  const storage = new MemoryStorage();
  const events: DurableEventsEvent[] = [];
  const durable = createDurableEvents({
    storage,
    fetch: network.fetch,
    retry: { initialDelayMs: 1000, maxDelayMs: 8000 },
    onEvent: (event) => events.push(event),
    ...options,
  });
  // Queue a batch the way the SDK would, then wait for its delivery attempt.
  const track = async (names: string[], key = 'env_key') => {
    await durable.fetch(
      EVENTS_URL,
      eventsInit(
        names.map((name) => sdkEvent(name)),
        key
      )
    );
  };
  return { durable, storage, network, events, track };
}

const ofType = <T extends DurableEventsEvent['type']>(
  events: DurableEventsEvent[],
  type: T
) =>
  events.filter(
    (event): event is Extract<DurableEventsEvent, { type: T }> =>
      event.type === type
  );

describe('delivery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('delivers queued batches oldest first and empties the queue', async () => {
    const network = createFakeNetwork(offline);
    const { durable, track } = setup(network);
    await track(['exposure']);
    await track(['purchase']);
    network.setResponder(() => 202);

    await durable.flush();

    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'exposure' }),
      expect.objectContaining({ event: 'purchase' }),
    ]);
    expect(network.eventRequests).toHaveLength(1); // merged into one request
    expect(network.eventRequests[0]!.headers['X-Environment-Key']).toBe(
      'env_key'
    );
    expect(await durable.getQueuedEventCount()).toBe(0);
  });

  it('keeps events while offline and retries with backoff', async () => {
    const network = createFakeNetwork(offline);
    const { durable, events, track } = setup(network);

    await track(['purchase']);
    await durable.flush();
    expect(await durable.getQueuedEventCount()).toBe(1);
    const retries = ofType(events, 'retry_scheduled');
    expect(retries.length).toBeGreaterThan(0);
    expect(retries.at(-1)!.delayMs).toBeGreaterThanOrEqual(500);

    network.setResponder(() => 202);
    await jest.advanceTimersByTimeAsync(10_000);

    expect(network.deliveredEvents()).toHaveLength(1);
    expect(await durable.getQueuedEventCount()).toBe(0);
  });

  it('does not hammer the network with each new event while a retry is pending', async () => {
    const network = createFakeNetwork(offline);
    const { durable, track } = setup(network);
    await track(['a']);
    await durable.flush();
    const attempts = network.fetch.mock.calls.length;

    await track(['b']);
    await track(['c']);
    await jest.advanceTimersByTimeAsync(0);

    expect(network.fetch.mock.calls.length).toBe(attempts);
    expect(await durable.getQueuedEventCount()).toBe(3);
  });

  it('splits requests by maxEventsPerRequest', async () => {
    const network = createFakeNetwork(offline);
    const { durable, track } = setup(network, { maxEventsPerRequest: 2 });
    await track(['a']);
    await track(['b']);
    await track(['c']);
    network.setResponder(() => 202);

    await durable.flush();

    expect(
      network.eventRequests.map(
        (r) => (r.body as { events: unknown[] }).events.length
      )
    ).toEqual([2, 1]);
  });

  it('never merges batches for different environment keys', async () => {
    const network = createFakeNetwork(offline);
    const { durable, track } = setup(network);
    await track(['a'], 'key_1');
    await track(['b'], 'key_2');
    network.setResponder(() => 202);

    await durable.flush();

    expect(
      network.eventRequests.map((r) => r.headers['X-Environment-Key'])
    ).toEqual(['key_1', 'key_2']);
  });

  it('drops events for an environment key the server refuses (401/403)', async () => {
    const network = createFakeNetwork(offline);
    const { durable, events, track } = setup(network);
    await track(['a'], 'revoked');
    await track(['b'], 'revoked');
    await track(['c'], 'valid');
    network.setResponder((request) =>
      request.headers['X-Environment-Key'] === 'revoked' ? 401 : 202
    );

    await durable.flush();

    expect(ofType(events, 'dropped')).toEqual([
      { type: 'dropped', events: 2, reason: 'unauthorised', status: 401 },
    ]);
    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'c' }),
    ]);
  });

  it.each([400, 500])(
    'drops a batch the server rejects with %i, like the SDK does',
    async (status) => {
      const network = createFakeNetwork(offline);
      const { durable, events, track } = setup(network);
      await track(['bad']);
      network.setResponder(() => status);

      await durable.flush();

      expect(ofType(events, 'dropped')).toEqual([
        { type: 'dropped', events: 1, reason: 'rejected', status },
      ]);
      expect(await durable.getQueuedEventCount()).toBe(0);
    }
  );

  it.each([408, 429, 502, 503, 504])('retries on %i', async (status) => {
    const network = createFakeNetwork(() => status);
    const { durable, events, track } = setup(network);
    await track(['a']);
    await durable.flush();

    expect(ofType(events, 'retry_scheduled').length).toBeGreaterThan(0);
    expect(await durable.getQueuedEventCount()).toBe(1);
  });

  it('retries batches one at a time after a 413 on a merged request', async () => {
    const network = createFakeNetwork(offline);
    const { durable, track } = setup(network);
    await track(['a']);
    await track(['b']);
    network.setResponder((request) =>
      (request.body as { events: unknown[] }).events.length > 1 ? 413 : 202
    );

    await durable.flush();

    expect(network.deliveredEvents()).toHaveLength(2);
    expect(await durable.getQueuedEventCount()).toBe(0);
  });

  it('drops events older than the server accepts instead of sending them', async () => {
    const network = createFakeNetwork(offline);
    const { durable, events } = setup(network);
    await durable.fetch(
      EVENTS_URL,
      eventsInit([
        sdkEvent('stale', Date.now() - 11 * DAY_MS),
        sdkEvent('fresh'),
      ])
    );
    network.setResponder(() => 202);

    await durable.flush();

    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'fresh' }),
    ]);
    expect(ofType(events, 'dropped')).toEqual([
      { type: 'dropped', events: 1, reason: 'expired' },
    ]);
  });

  it('treats a request that never answers as transient', async () => {
    const network = createFakeNetwork();
    network.fetch.mockImplementation(async (url: string) =>
      url.endsWith('/v1/events') ? new Promise(() => {}) : { status: 200 }
    );
    const { durable, events, track } = setup(network, {
      requestTimeoutMs: 3000,
    });
    await track(['a']);

    const flushing = durable.flush();
    await jest.advanceTimersByTimeAsync(3000);
    await flushing;

    expect(ofType(events, 'retry_scheduled')[0]?.reason).toBe('timeout');
    expect(await durable.getQueuedEventCount()).toBe(1);
  });

  it('stops timers on dispose but keeps the queue for the next session', async () => {
    const network = createFakeNetwork(offline);
    const { durable, storage, track } = setup(network);
    await track(['a']);
    await durable.flush();
    durable.dispose();

    network.setResponder(() => 202);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(network.deliveredEvents()).toHaveLength(0);

    const next = createDurableEvents({ storage, fetch: network.fetch });
    await next.flush();
    expect(network.deliveredEvents()).toHaveLength(1);
  });
});
