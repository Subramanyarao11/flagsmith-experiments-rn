import { createFlagsmithInstance } from '@flagsmith/react-native';
import { defaultAppState, webAppState, type PageLike } from '../webLifecycle';
import { createDurableEvents } from '../createDurableEvents';
import { watchAppState } from '../lifecycle';
import { createFakeNetwork, MemoryStorage, offline, settle } from './helpers';

type Listener = (event: unknown) => void;

function fakeTarget<T extends object>(extra: T) {
  const listeners = new Map<string, Set<Listener>>();
  return Object.assign(extra, {
    addEventListener(type: string, listener: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      listeners.get(type)?.forEach((listener) => listener({ type }));
    },
  });
}

function fakePage() {
  const win = fakeTarget({});
  const doc = fakeTarget({ visibilityState: 'visible' });
  const page: PageLike = { window: win, document: doc };
  return {
    page,
    hide() {
      doc.visibilityState = 'hidden';
      doc.dispatch('visibilitychange');
    },
    show() {
      doc.visibilityState = 'visible';
      doc.dispatch('visibilitychange');
    },
    unload() {
      win.dispatch('pagehide');
    },
    restore() {
      doc.visibilityState = 'visible';
      win.dispatch('pageshow');
    },
  };
}

describe('webAppState', () => {
  it('maps page visibility, pagehide and pageshow to app states', () => {
    const tab = fakePage();
    const appState = webAppState(tab.page);
    const seen: string[] = [];
    const subscription = appState.addEventListener('change', (s) =>
      seen.push(s)
    );

    expect(appState.currentState).toBe('active');
    tab.hide();
    tab.unload();
    tab.restore();
    subscription.remove();
    tab.hide();

    expect(seen).toEqual(['background', 'background', 'active']);
  });

  it('runs the background handler once when a hidden page is then unloaded', () => {
    const tab = fakePage();
    const onBackground = jest.fn();
    const onForeground = jest.fn();
    watchAppState({ onBackground, onForeground }, webAppState(tab.page));

    tab.hide();
    tab.unload();
    tab.show();

    expect(onBackground).toHaveBeenCalledTimes(1);
    expect(onForeground).toHaveBeenCalledTimes(1);
  });

  it('runs the background handler on an unload without a visibility change', () => {
    const tab = fakePage();
    const onBackground = jest.fn();
    watchAppState(
      { onBackground, onForeground: jest.fn() },
      webAppState(tab.page)
    );

    tab.unload();

    expect(onBackground).toHaveBeenCalledTimes(1);
  });

  it('has no lifecycle outside a browser and fails clearly when asked for one', () => {
    const appState = defaultAppState();
    expect(appState.currentState).toBe('active');
    expect(() =>
      appState.addEventListener('change', () => undefined).remove()
    ).not.toThrow();
    expect(() => webAppState(null)).toThrow(/browser window and document/);
  });
});

describe('in a browser tab', () => {
  it('keeps events through a tab close and delivers them on the next visit', async () => {
    const storage = new MemoryStorage(); // stands in for localStorage
    const network = createFakeNetwork(offline); // requests die with the tab
    const firstTab = fakePage();
    const first = createDurableEvents({ storage, fetch: network.fetch });
    const sdk = createFlagsmithInstance();
    await sdk.init({
      environmentID: 'env',
      api: 'https://flagsmith.example.test/api/v1/',
      identity: 'visitor_1',
      enableEvents: true,
      eventProcessorConfig: {
        eventsApiUrl: 'https://flagsmith.example.test/api/',
        flushInterval: 60_000,
      },
      fetch: first.fetch,
    });
    first.attach(sdk, {
      appState: webAppState(firstTab.page),
      writeThrough: false, // only the page lifecycle saves it here
    });
    sdk.trackEvent('purchase');
    firstTab.unload();
    await settle(10);
    first.dispose();
    await sdk.close(0);

    network.setResponder(() => 202);
    const second = createDurableEvents({ storage, fetch: network.fetch });
    await second.flush();
    second.dispose();

    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'purchase', identifier: 'visitor_1' }),
    ]);
  });
});
