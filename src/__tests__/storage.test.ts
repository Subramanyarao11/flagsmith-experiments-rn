import { createDurableEvents } from '../createDurableEvents';
import { memoryStorage, mmkvStorage, webStorage } from '../storage';
import { createFakeNetwork, EVENTS_URL, eventsInit, sdkEvent } from './helpers';

function fakeMMKV(version: 3 | 4) {
  const values = new Map<string, string>();
  const base = {
    values,
    getString: (key: string) => values.get(key),
    set: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  return version === 4
    ? { ...base, remove: (key: string) => values.delete(key) }
    : {
        ...base,
        delete: (key: string) => {
          values.delete(key);
        },
      };
}

function fakeLocalStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

describe.each([
  ['mmkvStorage (v4)', () => mmkvStorage(fakeMMKV(4))],
  ['mmkvStorage (v3)', () => mmkvStorage(fakeMMKV(3))],
  ['webStorage', () => webStorage(fakeLocalStorage())],
  ['memoryStorage', () => memoryStorage()],
])('%s', (_name, make) => {
  it('reads, writes and removes values', async () => {
    const storage = make();
    expect(await storage.getItem('k')).toBeNull();
    await storage.setItem('k', 'v');
    expect(await storage.getItem('k')).toBe('v');
    await storage.removeItem?.('k');
    expect(await storage.getItem('k')).toBeNull();
  });
});

it('a queue kept in MMKV survives a restart and is delivered', async () => {
  const mmkv = fakeMMKV(4);
  const offline = createFakeNetwork(() => new TypeError('offline'));
  const first = createDurableEvents({
    storage: mmkvStorage(mmkv),
    fetch: offline.fetch,
  });
  await first.fetch(EVENTS_URL, eventsInit([sdkEvent('purchase')]));
  first.dispose();
  expect(mmkv.values.size).toBe(1);

  const online = createFakeNetwork(() => 202);
  const second = createDurableEvents({
    storage: mmkvStorage(mmkv),
    fetch: online.fetch,
  });
  await second.flush();

  expect(online.deliveredEvents()).toEqual([
    expect.objectContaining({ event: 'purchase' }),
  ]);
  second.dispose();
});

it('webStorage uses localStorage by default and fails clearly without it', async () => {
  const local = fakeLocalStorage();
  (globalThis as { localStorage?: unknown }).localStorage = local;
  try {
    await webStorage().setItem('k', 'v');
    expect(local.values.get('k')).toBe('v');
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
  await expect(webStorage().getItem('k')).rejects.toThrow(/no localStorage/);
});
