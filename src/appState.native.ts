import { AppState } from 'react-native';
import type { AppStateLike } from './lifecycle';

/** On iOS and Android, React Native's `AppState`. */
export function defaultAppState(): AppStateLike {
  return AppState;
}
