import { createInterceptingFetch, parseEventRequest } from '../interceptor';
import type { StoredBatch } from '../store';
import { EVENTS_URL, eventsInit, sdkEvent } from './helpers';

describe('parseEventRequest', () => {
  it('recognises an SDK event upload', () => {
    const batch = parseEventRequest(
      EVENTS_URL,
      eventsInit([sdkEvent('purchase')], 'key_1'),
      1000
    );
    expect(batch).toMatchObject({
      endpoint: EVENTS_URL,
      events: [expect.objectContaining({ event: 'purchase' })],
      queuedAt: 1000,
    });
    expect(batch?.headers['X-Environment-Key']).toBe('key_1');
  });

  it('normalises the environment key header name', () => {
    const batch = parseEventRequest(
      EVENTS_URL,
      {
        method: 'post',
        headers: [['x-environment-key', 'key_2']],
        body: JSON.stringify({ events: [sdkEvent('a')] }),
      },
      0
    );
    expect(batch?.headers).toEqual({ 'X-Environment-Key': 'key_2' });
  });

  it.each([
    [
      'a flags request',
      'https://x.test/api/v1/flags/',
      eventsInit([sdkEvent('a')]),
    ],
    ['a GET to the events URL', EVENTS_URL, { method: 'GET' }],
    ['a body without events', EVENTS_URL, { method: 'POST', body: '{"x":1}' }],
    [
      'an empty events array',
      EVENTS_URL,
      { method: 'POST', body: '{"events":[]}' },
    ],
    ['a non-JSON body', EVENTS_URL, { method: 'POST', body: 'nope' }],
  ])('ignores %s', (_label, url, init) => {
    expect(parseEventRequest(url, init, 0)).toBeNull();
  });
});

describe('createInterceptingFetch', () => {
  const setup = (
    overrides: { enabled?: boolean; persistFails?: boolean } = {}
  ) => {
    const network = jest.fn(async () => ({ status: 200 }));
    const persisted: StoredBatch[] = [];
    const passthrough: string[] = [];
    const fetch = createInterceptingFetch({
      baseFetch: () => network,
      isEnabled: () => overrides.enabled ?? true,
      persist: async (batch) => {
        if (overrides.persistFails) {
          throw new Error('disk full');
        }
        persisted.push(batch);
      },
      onPassthrough: (reason) => passthrough.push(reason),
    });
    return { fetch, network, persisted, passthrough };
  };

  it('persists event uploads and acknowledges them without touching the network', async () => {
    const { fetch, network, persisted } = setup();
    const response = await fetch(
      EVENTS_URL,
      eventsInit([sdkEvent('purchase')])
    );

    expect(response.status).toBe(202);
    expect(network).not.toHaveBeenCalled();
    expect(persisted).toHaveLength(1);
  });

  it('sends other requests straight to the network', async () => {
    const { fetch, network, persisted } = setup();
    await fetch('https://x.test/api/v1/flags/', { method: 'GET' });

    expect(network).toHaveBeenCalledTimes(1);
    expect(persisted).toHaveLength(0);
  });

  it('passes event uploads through when disabled', async () => {
    const { fetch, network, persisted, passthrough } = setup({
      enabled: false,
    });
    await fetch(EVENTS_URL, eventsInit([sdkEvent('purchase')]));

    expect(network).toHaveBeenCalledTimes(1);
    expect(persisted).toHaveLength(0);
    expect(passthrough).toEqual(['disabled']);
  });

  it('falls back to the network when storage fails, so events are not lost', async () => {
    const { fetch, network, passthrough } = setup({ persistFails: true });
    const response = await fetch(
      EVENTS_URL,
      eventsInit([sdkEvent('purchase')])
    );

    expect(response.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(1);
    expect(passthrough).toEqual(['storage_error']);
  });
});
