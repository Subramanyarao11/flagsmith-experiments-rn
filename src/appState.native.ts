import { AppState } from 'react-native';
import type { AppStateLike, NetInfoLike } from './lifecycle';

/** On iOS and Android, React Native's `AppState`. */
export function defaultAppState(): AppStateLike {
  return AppState;
}

/**
 * On iOS and Android, none by default: pass NetInfo to `attach()` to deliver
 * as soon as the network returns, without adding a dependency here.
 */
export function defaultConnectivity(): NetInfoLike | null {
  return null;
}
