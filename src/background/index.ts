import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import type { DurableEvents } from '../createDurableEvents';

/** The task name used when none is given. */
export const DEFAULT_TASK_NAME = 'flagsmith-experiments-rn/deliver';

export interface BackgroundDeliveryOptions {
  /** Defaults to `DEFAULT_TASK_NAME`. */
  taskName?: string;
  /**
   * Shortest time between runs, in minutes. The OS treats it as a minimum and
   * often waits much longer. Expo's default is 12 hours; the minimum is 15.
   */
  minimumIntervalMinutes?: number;
}

// The durable instance each task delivers, set by registerBackgroundDelivery.
const instances = new Map<string, DurableEvents>();
// Builds an instance when none is registered, set by defineBackgroundDelivery.
const factories = new Map<string, () => DurableEvents>();

/**
 * The task body: delivers the queue of the instance registered under
 * `taskName`, or else of one built by its `defineBackgroundDelivery`
 * factory, which is disposed afterwards. Failed when a delivery attempt
 * failed and the events stay queued for a retry.
 */
async function runDelivery(
  taskName: string
): Promise<BackgroundTask.BackgroundTaskResult> {
  const registered = instances.get(taskName);
  if (registered) {
    return deliver(registered);
  }
  const create = factories.get(taskName);
  if (!create) {
    // Nothing registered or defined in this JavaScript context: nothing to send.
    return BackgroundTask.BackgroundTaskResult.Success;
  }
  let created: DurableEvents;
  try {
    created = create();
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
  try {
    return await deliver(created);
  } finally {
    created.dispose();
  }
}

async function deliver(
  durable: DurableEvents
): Promise<BackgroundTask.BackgroundTaskResult> {
  let failed = false;
  const unsubscribe = durable.subscribe((event) => {
    if (event.type === 'retry_scheduled') {
      failed = true;
    }
  });
  try {
    await durable.flush();
  } catch {
    failed = true;
  } finally {
    unsubscribe();
  }
  return failed
    ? BackgroundTask.BackgroundTaskResult.Failed
    : BackgroundTask.BackgroundTaskResult.Success;
}

function define(taskName: string): void {
  if (!TaskManager.isTaskDefined(taskName)) {
    TaskManager.defineTask(taskName, () => runDelivery(taskName));
  }
}

// TaskManager needs tasks defined while the bundle loads: on a background
// launch no component mounts, and a task defined later is never run.
define(DEFAULT_TASK_NAME);

/**
 * Lets the task deliver on a launch straight into the background, when the
 * app's own code has not run and no instance is registered: the task then
 * calls `create` for a fresh instance over the same storage, delivers what
 * earlier sessions queued, and disposes it. Call it in the global scope of a
 * module imported at startup, with the same `storage` and `storageKey` as
 * the app's instance. An instance passed to `registerBackgroundDelivery`
 * takes precedence.
 */
export function defineBackgroundDelivery(
  create: () => DurableEvents,
  options: Pick<BackgroundDeliveryOptions, 'taskName'> = {}
): void {
  const taskName = options.taskName ?? DEFAULT_TASK_NAME;
  define(taskName);
  factories.set(taskName, create);
}

/**
 * Delivers `durable`'s queue from a background task, on iOS and Android, when
 * the OS decides to run it. Pass the same instance the app attaches. Safe to
 * call again: the task is registered once and delivers the latest instance.
 * Resolves without registering where background tasks are unavailable (web).
 *
 * A custom `taskName` is defined when this is called, so call it in the
 * global scope of a module imported at startup, like `TaskManager.defineTask`.
 */
export async function registerBackgroundDelivery(
  durable: DurableEvents,
  options: BackgroundDeliveryOptions = {}
): Promise<void> {
  const taskName = options.taskName ?? DEFAULT_TASK_NAME;
  define(taskName);
  instances.set(taskName, durable);
  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
    return;
  }
  if (await TaskManager.isTaskRegisteredAsync(taskName)) {
    return;
  }
  await BackgroundTask.registerTaskAsync(
    taskName,
    options.minimumIntervalMinutes === undefined
      ? {}
      : { minimumInterval: options.minimumIntervalMinutes }
  );
}

/** Stops background delivery for `taskName`. Safe to call when it is not registered. */
export async function unregisterBackgroundDelivery(
  taskName: string = DEFAULT_TASK_NAME
): Promise<void> {
  instances.delete(taskName);
  if (
    (await BackgroundTask.getStatusAsync()) ===
      BackgroundTask.BackgroundTaskStatus.Available &&
    (await TaskManager.isTaskRegisteredAsync(taskName))
  ) {
    await BackgroundTask.unregisterTaskAsync(taskName);
  }
}
