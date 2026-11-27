import type { StorageAdapter } from './types';

/**
 * The part of a `react-native-mmkv` instance this package uses. v3 names the
 * removal method `delete`, v4 `remove`; either works.
 */
export interface MMKVLike {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  delete?(key: string): void;
  remove?(key: string): boolean | void;
}

/**
 * Stores the queue in MMKV. Writes are synchronous, so an event is on disk
 * before the next line of the app runs, and there is no per-value size limit
 * like Android AsyncStorage's.
 *
 * ```ts
 * import { createMMKV } from 'react-native-mmkv';
 * const durable = createDurableEvents({ storage: mmkvStorage(createMMKV()) });
 * ```
 */
export function mmkvStorage(mmkv: MMKVLike): StorageAdapter {
  return {
    getItem: async (key) => mmkv.getString(key) ?? null,
    setItem: async (key, value) => {
      mmkv.set(key, value);
    },
    removeItem: async (key) => {
      if (typeof mmkv.remove === 'function') {
        mmkv.remove(key);
      } else {
        mmkv.delete?.(key);
      }
    },
  };
}

/** The part of the Web Storage API this package uses. */
export interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Stores the queue in `localStorage` (the default) or another Web Storage
 * object, for React Native Web and other browser builds.
 */
export function webStorage(storage?: WebStorageLike): StorageAdapter {
  const resolve = (): WebStorageLike => {
    const target =
      storage ?? (globalThis as { localStorage?: WebStorageLike }).localStorage;
    if (!target) {
      throw new Error(
        'flagsmith-experiments-rn: no localStorage; pass a Web Storage object to webStorage()'
      );
    }
    return target;
  };
  return {
    getItem: async (key) => resolve().getItem(key),
    setItem: async (key, value) => resolve().setItem(key, value),
    removeItem: async (key) => resolve().removeItem(key),
  };
}

/**
 * Keeps the queue in memory only: events survive network failures while the
 * app runs, but not a kill. For tests and platforms without storage.
 */
export function memoryStorage(): StorageAdapter {
  const values = new Map<string, string>();
  return {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}
