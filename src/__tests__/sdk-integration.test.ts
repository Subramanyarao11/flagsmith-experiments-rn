/**
 * End-to-end behaviour with the real @flagsmith/react-native SDK and a fake
 * network. "Killing" the app means dropping the SDK and durable instances
 * without any shutdown; only storage survives, as on a device.
 */
import {
  createFlagsmithInstance,
  FlagSource,
  type IFlagsmithResponse,
} from '@flagsmith/react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { createElement } from 'react';
import { createDurableEvents } from '../createDurableEvents';
import type { AppStateLike } from '../lifecycle';
import type { FetchLike } from '../types';
import { ExperimentDebugPanel } from '../react/ExperimentDebugPanel';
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
    durable.attach(sdk, { appState, writeThrough: false });
    sdk.trackEvent('purchase');
    expect(await durable.getQueuedEventCount()).toBe(0);

    change('background');
    await settle(10);

    expect(await durable.getQueuedEventCount()).toBe(1);
    durable.dispose();
  });

  describe('write-through', () => {
    // A kill straight after trackEvent: no timed flush, no background event.
    async function purchaseThenKill(writeThrough: boolean) {
      const storage = new MemoryStorage();
      const network = createFakeNetwork(offline);
      const first = createDurableEvents({ storage, fetch: network.fetch });
      const sdk = await startSdk(first.fetch); // 60 s flush interval
      first.attach(sdk, { appState: fakeAppState().appState, writeThrough });
      sdk.trackEvent('purchase', { value: 10 });
      await settle(); // a few ms: one storage write, no timer
      first.dispose(); // killed

      network.setResponder(() => 202);
      const second = createDurableEvents({ storage, fetch: network.fetch });
      second.attach(await startSdk(second.fetch), {
        appState: fakeAppState().appState,
      });
      await second.flush();
      second.dispose();
      return network.deliveredEvents();
    }

    it('saves an event as soon as it is tracked, so a kill right after it loses nothing', async () => {
      expect(await purchaseThenKill(true)).toEqual([
        expect.objectContaining({ event: 'purchase', value: '10' }),
      ]);
    });

    it('without it, an event still in the SDK buffer is lost on a kill', async () => {
      expect(await purchaseThenKill(false)).toEqual([]);
    });

    it('saves a burst of events together, in one write', async () => {
      const storage = new MemoryStorage();
      const durable = createDurableEvents({
        storage,
        fetch: createFakeNetwork(offline).fetch,
      });
      const sdk = await startSdk(durable.fetch);
      durable.attach(sdk, { appState: fakeAppState().appState });
      const writesBefore = storage.writes;
      sdk.trackEvent('add_to_cart');
      sdk.trackEvent('begin_checkout');
      sdk.trackEvent('purchase');
      await settle();

      expect(await durable.getQueuedEventCount()).toBe(3);
      expect(storage.writes - writesBefore).toBe(1);
      durable.dispose();
    });

    it('does nothing while durable delivery is disabled', async () => {
      const storage = new MemoryStorage();
      const network = createFakeNetwork();
      const durable = createDurableEvents({
        storage,
        fetch: network.fetch,
        enabled: false,
      });
      const sdk = await startSdk(durable.fetch);
      durable.attach(sdk, { appState: fakeAppState().appState });
      sdk.trackEvent('purchase');
      await settle();

      expect(network.eventRequests).toHaveLength(0); // waits for the SDK timer, like stock
      durable.dispose();
    });

    it('restores the SDK methods on detach', async () => {
      const durable = createDurableEvents({
        storage: new MemoryStorage(),
        fetch: createFakeNetwork().fetch,
      });
      const sdk = await startSdk(durable.fetch);
      const { trackEvent, getExperimentFlag } = sdk;
      const detach = durable.attach(sdk, {
        appState: fakeAppState().appState,
      });
      expect(sdk.trackEvent).not.toBe(trackEvent);

      detach();

      expect(sdk.trackEvent).toBe(trackEvent);
      expect(sdk.getExperimentFlag).toBe(getExperimentFlag);
      durable.dispose();
    });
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

  it('reads the real SDK assignment without recording exposures across flushes', async () => {
    const identityFlags: NonNullable<IFlagsmithResponse['flags']> = [
      {
        enabled: true,
        feature_state_value: 'enabled',
        variant: 'variant_b',
        feature: { id: 17, name: 'Checkout Button' },
        metadata: {
          experiment: {
            id: 5,
            name: 'Checkout experiment',
            in_experiment: true,
          },
        },
      },
    ];
    const storage = new MemoryStorage();
    const network = createFakeNetwork(() => 202, identityFlags);
    const durable = createDurableEvents({ storage, fetch: network.fetch });

    try {
      const sdk = await startSdk(durable.fetch);
      expect(sdk.getState().flags?.checkout_button).toMatchObject({
        value: 'enabled',
        variant: 'variant_b',
        experiment: { inExperiment: true },
      });
      expect(sdk.loadingState?.source).toBe(FlagSource.SERVER);

      const getExperimentFlag = jest.spyOn(sdk, 'getExperimentFlag');
      await render(
        createElement(ExperimentDebugPanel, {
          durable,
          flagsmith: sdk,
          flagName: 'Checkout Button',
          identity: 'user_42',
          defaultOpen: true,
        })
      );

      expect(screen.getByText('variant_b')).toBeOnTheScreen();
      expect(screen.getByText('enabled')).toBeOnTheScreen();

      const eventNames = ['add_to_cart', 'begin_checkout', 'purchase'] as const;
      for (const [index, eventName] of eventNames.entries()) {
        await act(async () => {
          sdk.trackEvent(eventName, { value: index + 1 });
          await sdk.flushEvents();
        });
        await waitFor(() =>
          expect(screen.getAllByText(/queued /)).toHaveLength(index + 1)
        );

        await act(async () => {
          await durable.flush();
        });
        await waitFor(() =>
          expect(screen.getAllByText(/delivered /)).toHaveLength(index + 1)
        );
      }

      expect(getExperimentFlag).not.toHaveBeenCalled();
      const deliveredEvents = network.deliveredEvents();
      expect(
        deliveredEvents.map((event) => (event as { event: string }).event)
      ).toEqual(eventNames);
      expect(deliveredEvents).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: '$flag_exposure' }),
        ])
      );
    } finally {
      durable.dispose();
    }
  });
});
