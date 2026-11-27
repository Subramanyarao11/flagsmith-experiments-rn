/**
 * End-to-end behaviour with the real @flagsmith/react-native SDK and a fake
 * network. "Killing" the app means dropping the SDK and durable instances
 * without any shutdown; only storage survives, as on a device.
 */
import { createFlagsmithInstance } from '@flagsmith/react-native';
import { createDurableEvents } from '../createDurableEvents';
import type { AppStateLike } from '../lifecycle';
import type { FetchLike } from '../types';
import { createFakeNetwork, MemoryStorage, offline, settle } from './helpers';

const API = 'https://flagsmith.example.test/api/v1/';
const EVENTS_API = 'https://flagsmith.example.test/api/';
const ENV_KEY = 'test_environment_key';

type Sdk = ReturnType<typeof createFlagsmithInstance>;
const instances: Sdk[] = [];

async function startSdk(fetch: FetchLike, flushInterval = 60_000) {
  const sdk = createFlagsmithInstance();
  instances.push(sdk);
  await sdk.init({
    environmentID: ENV_KEY,
    api: API,
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: EVENTS_API, flushInterval },
    fetch,
  });
  await sdk.identify('user_42');
  return sdk;
}

function fakeAppState() {
  let listener: ((state: string) => void) | null = null;
  const appState: AppStateLike = {
    currentState: 'active',
    addEventListener: (_type, next) => {
      listener = next;
      return { remove: () => (listener = null) };
    },
  };
  return { appState, change: (state: string) => listener?.(state) };
}

afterEach(async () => {
  // Stop SDK timers so Jest can exit; a real kill would not do this.
  await Promise.all(instances.splice(0).map((sdk) => sdk.close(0)));
});

describe('with the stock SDK (baseline)', () => {
  it('loses events when the app is killed before they reach the server', async () => {
    const network = createFakeNetwork(offline);
    const sdk = await startSdk(network.fetch);
    sdk.trackEvent('purchase', { value: 10 });
    await sdk.flushEvents(); // fails: offline; the batch stays in memory only

    // App killed. Next launch, network back.
    network.setResponder(() => 202);
    await startSdk(network.fetch);
    await settle();

    expect(network.deliveredEvents()).toHaveLength(0);
  });
});

describe('with createDurableEvents', () => {
  it('delivers events from a killed session on the next launch', async () => {
    const storage = new MemoryStorage();
    const network = createFakeNetwork(offline);

    const first = createDurableEvents({ storage, fetch: network.fetch });
    const sdk = await startSdk(first.fetch);
    sdk.trackEvent('purchase', { value: 10 });
    await sdk.flushEvents(); // persisted, acknowledged to the SDK
    first.dispose(); // app killed

    network.setResponder(() => 202);
    const second = createDurableEvents({ storage, fetch: network.fetch });
    second.attach(await startSdk(second.fetch), {
      appState: fakeAppState().appState,
    });
    await second.flush();

    const delivered = network.deliveredEvents();
    expect(delivered).toEqual([
      expect.objectContaining({
        event: 'purchase',
        identifier: 'user_42',
        value: '10',
      }),
    ]);
    expect(network.eventRequests[0]!.headers['X-Environment-Key']).toBe(
      ENV_KEY
    );
    second.dispose();
  });

  it('persists the SDK buffer as soon as the app leaves the foreground', async () => {
    const storage = new MemoryStorage();
    const network = createFakeNetwork(offline);
    const { appState, change } = fakeAppState();

    const durable = createDurableEvents({ storage, fetch: network.fetch });
    const sdk = await startSdk(durable.fetch); // 60s flush interval: nothing sent yet
    durable.attach(sdk, { appState });
    sdk.trackEvent('purchase');
    expect(await durable.getQueuedEventCount()).toBe(0);

    change('background');
    await settle(10);

    expect(await durable.getQueuedEventCount()).toBe(1);
    durable.dispose();
  });

  it('behaves like the stock SDK when disabled', async () => {
    const storage = new MemoryStorage();
    const network = createFakeNetwork();
    const durable = createDurableEvents({
      storage,
      fetch: network.fetch,
      enabled: false,
    });
    const sdk = await startSdk(durable.fetch);
    sdk.trackEvent('purchase');
    await sdk.flushEvents();

    expect(network.deliveredEvents()).toHaveLength(1);
    expect(storage.writes).toBe(0);
    durable.dispose();
  });
});
