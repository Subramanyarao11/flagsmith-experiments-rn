import { createDurableEvents } from '../../createDurableEvents';
import {
  createFakeNetwork,
  EVENTS_URL,
  eventsInit,
  MemoryStorage,
  offline,
  sdkEvent,
} from '../../__tests__/helpers';

type Task = () => Promise<number>;

// Mocked Expo modules: TaskManager keeps defined tasks in a map, and
// BackgroundTask keeps the registered names in a set.
const mockTasks = new Map<string, Task>();
const mockRegistered = new Set<string>();
const mockStatus = { value: 2 };

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn((name: string, task: Task) => mockTasks.set(name, task)),
  isTaskDefined: jest.fn((name: string) => mockTasks.has(name)),
  isTaskRegisteredAsync: jest.fn(async (name: string) =>
    mockRegistered.has(name)
  ),
}));

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
  BackgroundTaskStatus: { Restricted: 1, Available: 2 },
  getStatusAsync: jest.fn(async () => mockStatus.value),
  registerTaskAsync: jest.fn(async (name: string) => {
    mockRegistered.add(name);
  }),
  unregisterTaskAsync: jest.fn(async (name: string) => {
    mockRegistered.delete(name);
  }),
}));

// Imported after the mocks so the module's top-level defineTask uses them.
const BackgroundTask = jest.requireMock('expo-background-task');
const {
  DEFAULT_TASK_NAME,
  registerBackgroundDelivery,
  unregisterBackgroundDelivery,
} = require('..') as typeof import('..');

const SUCCESS = 1;
const FAILED = 2;

/** A durable instance with one event queued while offline. */
async function queuedOffline() {
  const network = createFakeNetwork(offline);
  const durable = createDurableEvents({
    storage: new MemoryStorage(),
    fetch: network.fetch,
    retry: { initialDelayMs: 60_000, maxDelayMs: 60_000 },
  });
  await durable.fetch(EVENTS_URL, eventsInit([sdkEvent('purchase')]));
  await durable.flush();
  expect(await durable.getQueuedEventCount()).toBe(1);
  return { durable, network };
}

const runTask = (name = DEFAULT_TASK_NAME) => mockTasks.get(name)!();

describe('background delivery', () => {
  let dispose: Array<() => void> = [];

  beforeEach(() => {
    jest.useFakeTimers();
    mockRegistered.clear();
    mockStatus.value = 2;
    BackgroundTask.registerTaskAsync.mockClear();
    BackgroundTask.unregisterTaskAsync.mockClear();
  });

  afterEach(async () => {
    await unregisterBackgroundDelivery();
    dispose.forEach((fn) => fn());
    dispose = [];
    jest.useRealTimers();
  });

  it('defines the default task when the module loads', () => {
    expect(mockTasks.has(DEFAULT_TASK_NAME)).toBe(true);
  });

  it('delivers the queue and returns Success', async () => {
    const { durable, network } = await queuedOffline();
    dispose.push(() => durable.dispose());
    await registerBackgroundDelivery(durable, { minimumIntervalMinutes: 15 });
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith(
      DEFAULT_TASK_NAME,
      { minimumInterval: 15 }
    );

    network.setResponder(() => 202);
    await expect(runTask()).resolves.toBe(SUCCESS);

    expect(network.deliveredEvents()).toEqual([
      expect.objectContaining({ event: 'purchase' }),
    ]);
    expect(await durable.getQueuedEventCount()).toBe(0);
  });

  it('returns Failed and keeps the events when delivery fails', async () => {
    const { durable } = await queuedOffline();
    dispose.push(() => durable.dispose());
    await registerBackgroundDelivery(durable);

    await expect(runTask()).resolves.toBe(FAILED);
    expect(await durable.getQueuedEventCount()).toBe(1);
  });

  it('returns Success with nothing registered in this JavaScript context', async () => {
    await expect(runTask()).resolves.toBe(SUCCESS);
  });

  it('registers once and delivers the latest instance', async () => {
    const first = await queuedOffline();
    const second = await queuedOffline();
    dispose.push(
      () => first.durable.dispose(),
      () => second.durable.dispose()
    );

    await registerBackgroundDelivery(first.durable);
    await registerBackgroundDelivery(second.durable);
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledTimes(1);

    second.network.setResponder(() => 202);
    await expect(runTask()).resolves.toBe(SUCCESS);
    expect(second.network.deliveredEvents()).toHaveLength(1);
    expect(first.network.deliveredEvents()).toHaveLength(0);
  });

  it('unregisters once, and does nothing when not registered', async () => {
    const { durable, network } = await queuedOffline();
    dispose.push(() => durable.dispose());
    await registerBackgroundDelivery(durable);

    await unregisterBackgroundDelivery();
    await unregisterBackgroundDelivery();
    expect(BackgroundTask.unregisterTaskAsync).toHaveBeenCalledTimes(1);

    // The task no longer has an instance to deliver.
    network.setResponder(() => 202);
    await expect(runTask()).resolves.toBe(SUCCESS);
    expect(network.deliveredEvents()).toHaveLength(0);
  });

  it('defines and registers a custom task name', async () => {
    const { durable } = await queuedOffline();
    dispose.push(() => durable.dispose());
    await registerBackgroundDelivery(durable, { taskName: 'custom' });

    expect(mockTasks.has('custom')).toBe(true);
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith('custom', {});
    await unregisterBackgroundDelivery('custom');
    expect(mockRegistered.has('custom')).toBe(false);
  });

  it('skips registering where background tasks are unavailable (web)', async () => {
    mockStatus.value = 1;
    const { durable } = await queuedOffline();
    dispose.push(() => durable.dispose());

    await registerBackgroundDelivery(durable);
    await unregisterBackgroundDelivery();
    expect(BackgroundTask.registerTaskAsync).not.toHaveBeenCalled();
    expect(BackgroundTask.unregisterTaskAsync).not.toHaveBeenCalled();
  });
});
