import { useEffect, useState } from 'react';
import type { DurableEvents } from '../createDurableEvents';
import type { DurableEventsEvent } from '../types';

export interface DurableEventHistoryEntry {
  event: DurableEventsEvent;
  timestamp: number;
}

export interface DurableEventsState {
  queuedEvents: number;
  lastEvents: DurableEventHistoryEntry[];
  isEnabled: boolean;
}

const EMPTY_STATE: DurableEventsState = {
  queuedEvents: 0,
  lastEvents: [],
  isEnabled: false,
};

interface DurableEventsSnapshot {
  durable: DurableEvents | null;
  state: DurableEventsState;
}

/**
 * Subscribe to durable queue activity and keep its stored event count current.
 * `isEnabled` refreshes on queue events and hook renders, so external
 * `setEnabled()` calls appear on the next event or re-render.
 */
export function useDurableEvents(
  durable: DurableEvents | null
): DurableEventsState {
  const [snapshot, setSnapshot] = useState<DurableEventsSnapshot>({
    durable: null,
    state: EMPTY_STATE,
  });

  useEffect(() => {
    if (!durable) {
      return undefined;
    }

    let active = true;
    let refreshVersion = 0;

    const update = (
      updater: (state: DurableEventsState) => DurableEventsState
    ) => {
      if (!active) {
        return;
      }
      setSnapshot((current) => {
        if (!active) {
          return current;
        }
        const state = current.durable === durable ? current.state : EMPTY_STATE;
        return { durable, state: updater(state) };
      });
    };

    update(() => ({ ...EMPTY_STATE, isEnabled: durable.isEnabled() }));

    const refreshQueuedEvents = async () => {
      const version = ++refreshVersion;
      const queuedEvents = await durable.getQueuedEventCount();
      if (!active || version !== refreshVersion) {
        return;
      }
      update((state) => ({
        ...state,
        queuedEvents,
        isEnabled: durable.isEnabled(),
      }));
    };

    const refresh = () => {
      refreshQueuedEvents().catch(() => undefined);
    };

    const unsubscribe = durable.subscribe((event) => {
      if (!active) {
        return;
      }
      update((state) => ({
        ...state,
        lastEvents: [
          { event, timestamp: Date.now() },
          ...state.lastEvents,
        ].slice(0, 8),
        isEnabled: durable.isEnabled(),
      }));
      refresh();
    });

    refresh();

    return () => {
      active = false;
      refreshVersion += 1;
      unsubscribe();
    };
  }, [durable]);

  const state = snapshot.durable === durable ? snapshot.state : EMPTY_STATE;
  return {
    ...state,
    isEnabled: durable?.isEnabled() ?? false,
  };
}
