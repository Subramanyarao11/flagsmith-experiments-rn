import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { DurableEvents } from '../../createDurableEvents';
import type { DurableEventsEvent } from '../../types';
import { useDurableEvents } from '../useDurableEvents';

function createDurableMock(initialCount = 0) {
  let count = initialCount;
  let listener: ((event: DurableEventsEvent) => void) | undefined;
  const unsubscribe = jest.fn();
  const durable = {
    isEnabled: jest.fn(() => true),
    getQueuedEventCount: jest.fn(async () => count),
    subscribe: jest.fn((callback: (event: DurableEventsEvent) => void) => {
      listener = callback;
      return unsubscribe;
    }),
  } as unknown as DurableEvents;

  return {
    durable,
    unsubscribe,
    getCount: durable.getQueuedEventCount as jest.Mock,
    emit(event: DurableEventsEvent) {
      listener?.(event);
    },
    setCount(next: number) {
      count = next;
    },
  };
}

describe('useDurableEvents', () => {
  it('refreshes the count and records queue events', async () => {
    const mock = createDurableMock(2);
    const { result } = await renderHook(() => useDurableEvents(mock.durable));

    await waitFor(() => expect(result.current.queuedEvents).toBe(2));

    const event: DurableEventsEvent = {
      type: 'queued',
      events: 3,
      queuedEvents: 5,
    };
    mock.setCount(5);
    await act(async () => mock.emit(event));

    await waitFor(() => expect(result.current.queuedEvents).toBe(5));
    expect(result.current.lastEvents[0]?.event).toEqual(event);
    expect(result.current.lastEvents[0]?.timestamp).toEqual(expect.any(Number));
    expect(result.current.isEnabled).toBe(true);
  });

  it('unsubscribes on unmount and ignores later events', async () => {
    const mock = createDurableMock();
    const { unmount } = await renderHook(() => useDurableEvents(mock.durable));
    await waitFor(() => expect(mock.getCount).toHaveBeenCalledTimes(1));

    await unmount();
    expect(mock.unsubscribe).toHaveBeenCalledTimes(1);
    mock.emit({ type: 'queued', events: 1, queuedEvents: 1 });
    expect(mock.getCount).toHaveBeenCalledTimes(1);
  });

  it('returns an empty state for the stock variant', async () => {
    const { result } = await renderHook(() => useDurableEvents(null));

    expect(result.current).toEqual({
      queuedEvents: 0,
      lastEvents: [],
      isEnabled: false,
    });
  });
});
