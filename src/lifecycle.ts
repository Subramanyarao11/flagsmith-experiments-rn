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
