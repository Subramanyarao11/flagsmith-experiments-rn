import { createDurableEvents } from '../createDurableEvents';
import { watchConnectivity, type NetInfoLike } from '../lifecycle';
import { webConnectivity, type PageLike } from '../webLifecycle';
import {
  createFakeNetwork,
  EVENTS_URL,
  eventsInit,
  MemoryStorage,
  offline,
  sdkEvent,
  settle,
} from './helpers';

type State = {
  isConnected: boolean | null;
  isInternetReachable?: boolean | null;
};

function fakeNetInfo(initial: State) {
  let listener: ((s: State) => void) | null = null;
  const unsubscribe = jest.fn(() => {
    listener = null;
  });
  const netInfo: NetInfoLike = {
    addEventListener(next) {
      listener = next;
      next(initial); // NetInfo reports the current state on subscribe
      return unsubscribe;
    },
  };
  return { netInfo, unsubscribe, set: (s: State) => listener?.(s) };
}

describe('watchConnectivity', () => {
  it('calls back each time the connection comes back, not on subscribe', () => {
    const net = fakeNetInfo({ isConnected: false });
    const onOnline = jest.fn();
    watchConnectivity(net.netInfo, onOnline);
    expect(onOnline).not.toHaveBeenCalled();

    net.set({ isConnected: true });
    net.set({ isConnected: true });
    net.set({ isConnected: false });
    net.set({ isConnected: true });

    expect(onOnline).toHaveBeenCalledTimes(2);
  });

  it('treats a connection without internet as offline', () => {
    const net = fakeNetInfo({ isConnected: false });
    const onOnline = jest.fn();
    watchConnectivity(net.netInfo, onOnline);

    net.set({ isConnected: true, isInternetReachable: false });
    expect(onOnline).not.toHaveBeenCalled();
    net.set({ isConnected: true, isInternetReachable: true });
    expect(onOnline).toHaveBeenCalledTimes(1);
  });
});

describe('attach({ netInfo })', () => {
  it('delivers the queue as soon as the network returns, skipping the backoff', async () => {
    const network = createFakeNetwork(offline);
    const durable = createDurableEvents({
      storage: new MemoryStorage(),
      fetch: network.fetch,
      retry: { initialDelayMs: 60_000, maxDelayMs: 60_000 },
    });
    const net = fakeNetInfo({ isConnected: false });
    const client = { flushEvents: async () => undefined };
    durable.attach(client, {
      appState: { addEventListener: () => ({ remove: () => undefined }) },
      netInfo: net.netInfo,
    });
    await durable.fetch(EVENTS_URL, eventsInit([sdkEvent('purchase')]));
    await settle(10); // first attempt fails; next retry is a minute away

    network.setResponder(() => 202);
    net.set({ isConnected: true });
    await settle(10);

    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'purchase' }),
    ]);
    durable.dispose();
    expect(net.unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('webConnectivity', () => {
  it('reports the browser online and offline events', () => {
    const listeners = new Map<string, () => void>();
    const target = {
      addEventListener: (t: string, l: () => void) => listeners.set(t, l),
      removeEventListener: (t: string) => listeners.delete(t),
    };
    const page = { window: target, document: target } as unknown as PageLike;
    const seen: Array<boolean | null> = [];
    const stop = webConnectivity(page)!.addEventListener((s) =>
      seen.push(s.isConnected)
    );

    listeners.get('offline')!();
    listeners.get('online')!();
    stop();

    expect(seen).toEqual([true, false, true]);
    expect(listeners.size).toBe(0);
  });

  it('is absent outside a browser', () => {
    expect(webConnectivity(null)).toBeNull();
  });
});
