import { defaultAppState } from './appState';

export type AppStateStatusLike = string;

/** The part of React Native's `AppState` this package uses. */
export interface AppStateLike {
  currentState?: AppStateStatusLike | null;
  addEventListener(
    type: 'change',
    listener: (state: AppStateStatusLike) => void
  ): { remove(): void };
}

export interface LifecycleHandlers {
  /** The app is leaving the foreground: persist anything still in memory. */
  onBackground: () => void;
  /** The app is in the foreground again: deliver the queue. */
  onForeground: () => void;
}

/** Subscribes to app state changes. Returns the unsubscribe function. */
export function watchAppState(
  handlers: LifecycleHandlers,
  appState: AppStateLike = defaultAppState()
): () => void {
  let previous = appState.currentState ?? 'active';
  const subscription = appState.addEventListener('change', (next) => {
    if (next === previous) {
      return;
    }
    if (next === 'background' || next === 'inactive') {
      if (previous === 'active') {
        handlers.onBackground();
      }
    } else if (next === 'active') {
      handlers.onForeground();
    }
    previous = next;
  });
  return () => subscription.remove();
}

/**
 * Connectivity source. `@react-native-community/netinfo`'s default export
 * fits: `addEventListener` calls back with the state and returns an
 * unsubscribe function.
 */
export interface NetInfoLike {
  addEventListener(
    listener: (state: {
      isConnected: boolean | null;
      isInternetReachable?: boolean | null;
    }) => void
  ): () => void;
}

/** Calls `onOnline` each time connectivity comes back. Returns the unsubscribe function. */
export function watchConnectivity(
  netInfo: NetInfoLike,
  onOnline: () => void
): () => void {
  let online: boolean | null = null;
  return netInfo.addEventListener((state) => {
    const next =
      state.isConnected === true && state.isInternetReachable !== false;
    if (next && online === false) {
      onOnline();
    }
    online = next;
  });
}
