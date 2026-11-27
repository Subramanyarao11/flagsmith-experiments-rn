import type {
  AppStateLike,
  AppStateStatusLike,
  NetInfoLike,
} from './lifecycle';

/** The parts of `window` and `document` the browser lifecycle uses. */
export interface PageLike {
  window: {
    addEventListener(type: string, listener: (event: unknown) => void): void;
    removeEventListener(type: string, listener: (event: unknown) => void): void;
  };
  document: {
    visibilityState?: string;
    addEventListener(type: string, listener: (event: unknown) => void): void;
    removeEventListener(type: string, listener: (event: unknown) => void): void;
  };
}

const currentPage = (): PageLike | null => {
  const g = globalThis as Partial<PageLike>;
  return g.window?.addEventListener && g.document?.addEventListener
    ? (g as PageLike)
    : null;
};

/**
 * App state for browsers: `active` while the page is visible, `background`
 * when it is hidden or being unloaded (`visibilitychange`, `pagehide`), and
 * `active` again when it is shown or restored from the back/forward cache.
 */
export function webAppState(
  page: PageLike | null = currentPage()
): AppStateLike {
  if (!page) {
    throw new Error(
      'flagsmith-experiments-rn: webAppState() needs a browser window and document'
    );
  }
  const { window: win, document: doc } = page;
  const state = (): AppStateStatusLike =>
    doc.visibilityState === 'hidden' ? 'background' : 'active';
  return {
    get currentState() {
      return state();
    },
    addEventListener(_type, listener) {
      const onVisibility = () => listener(state());
      const onHide = () => listener('background');
      const onShow = () => listener(state());
      doc.addEventListener('visibilitychange', onVisibility);
      win.addEventListener('pagehide', onHide);
      win.addEventListener('pageshow', onShow);
      return {
        remove() {
          doc.removeEventListener('visibilitychange', onVisibility);
          win.removeEventListener('pagehide', onHide);
          win.removeEventListener('pageshow', onShow);
        },
      };
    },
  };
}

const noLifecycle: AppStateLike = {
  currentState: 'active',
  addEventListener: () => ({ remove: () => undefined }),
};

/** In browsers, the page lifecycle; elsewhere (Node), none. */
export function defaultAppState(): AppStateLike {
  const page = currentPage();
  return page ? webAppState(page) : noLifecycle;
}

/** Connectivity from the browser's `online` and `offline` events. */
export function webConnectivity(
  page: PageLike | null = currentPage()
): NetInfoLike | null {
  if (!page) {
    return null;
  }
  const win = page.window;
  return {
    addEventListener(listener) {
      const onOnline = () => listener({ isConnected: true });
      const onOffline = () => listener({ isConnected: false });
      win.addEventListener('online', onOnline);
      win.addEventListener('offline', onOffline);
      const nav = (globalThis as { navigator?: { onLine?: boolean } })
        .navigator;
      listener({ isConnected: nav?.onLine ?? true });
      return () => {
        win.removeEventListener('online', onOnline);
        win.removeEventListener('offline', onOffline);
      };
    },
  };
}

/** In browsers, the `online` event; elsewhere, nothing unless passed in. */
export function defaultConnectivity(): NetInfoLike | null {
  return webConnectivity();
}
