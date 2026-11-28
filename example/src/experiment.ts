import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { Platform } from 'react-native';
import { createFlagsmithInstance } from '@flagsmith/react-native';
import {
  createDurableEvents,
  type DurableEvents,
} from '@subramanyarao11/flagsmith-experiments-rn';
import {
  defineBackgroundDelivery,
  registerBackgroundDelivery,
} from '@subramanyarao11/flagsmith-experiments-rn/background';
import { FLAG_NAME, GROUND_TRUTH_EVENT, type AppConfig } from './config';

export type Variant = 'stock' | 'durable';

type Flagsmith = ReturnType<typeof createFlagsmithInstance>;

export interface Session {
  userId: string;
  variant: Variant;
  inExperiment: boolean;
  flagsmith: Flagsmith;
  /** Present only for the durable variant. */
  durable: DurableEvents | null;
  dispose(): void;
}

const USER_ID_KEY = 'example/user-id';

// On a launch straight into the background no session starts, so the task
// builds its own instance over the same storage. Stock shoppers never queue
// anything, so for them it finds nothing to send.
defineBackgroundDelivery(() => createDurableEvents({ storage: AsyncStorage }));

export async function getUserId(): Promise<string> {
  const saved = await AsyncStorage.getItem(USER_ID_KEY);
  if (saved) {
    return saved;
  }
  const id = `shopper_${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  await AsyncStorage.setItem(USER_ID_KEY, id);
  return id;
}

export async function resetUserId(): Promise<void> {
  await AsyncStorage.removeItem(USER_ID_KEY);
}

/**
 * Starts Flagsmith for this shopper.
 *
 * The variant decides how events are delivered, so it must be known before
 * the real SDK starts. A probe instance with events off reads the assignment
 * (no exposure recorded), then the real instance starts with that variant's
 * configuration and records the exposure via getExperimentFlag:
 *
 * - stock: the SDK as shipped (default 10 s flush, global fetch). On web only,
 *   the global fetch is bound to the window: the SDK calls it as a method of
 *   its event processor, which browsers reject with "Illegal invocation", so
 *   stock events would never leave a browser at all (see browserFetch).
 * - durable: this package's recommended setup (1 s flush, durable fetch, attach)
 */
export async function startSession(config: AppConfig): Promise<Session> {
  const userId = await getUserId();

  const probe = createFlagsmithInstance();
  await probe.init({
    environmentID: config.environmentKey,
    api: config.apiUrl,
    identity: userId,
  });
  const variant: Variant =
    probe.getValue(FLAG_NAME) === 'durable' ? 'durable' : 'stock';
  await probe.close(0);

  const durable =
    variant === 'durable'
      ? createDurableEvents({ storage: AsyncStorage })
      : null;

  const flagsmith = createFlagsmithInstance();
  await flagsmith.init({
    environmentID: config.environmentKey,
    api: config.apiUrl,
    identity: userId,
    enableEvents: true,
    eventProcessorConfig: {
      eventsApiUrl: config.eventsApiUrl,
      ...(durable ? { flushInterval: 1000 } : {}),
    },
    ...(durable ? { fetch: durable.fetch } : browserFetch()),
  });

  const flag = flagsmith.getExperimentFlag(FLAG_NAME);
  const inExperiment = Boolean(flag?.experiment?.inExperiment);

  const cleanups: Array<() => void> = [];
  if (durable) {
    // Deliver as soon as the network returns, not only on the next launch.
    cleanups.push(durable.attach(flagsmith, { netInfo: NetInfo }));
    registerBackgroundDelivery(durable).catch(() => undefined);
  }

  return {
    userId,
    variant,
    inExperiment,
    flagsmith,
    durable,
    dispose() {
      cleanups.forEach((cleanup) => cleanup());
      durable?.dispose();
      flagsmith.close(0).catch(() => undefined);
    },
  };
}

/**
 * @flagsmith/react-native 12.6.0 stores the global fetch on its event
 * processor and calls it as `this.fetch(...)`. Browsers throw "Illegal
 * invocation" for a fetch called with any `this` but the window, the SDK
 * treats that as a failed flush and keeps the events, so on web the stock
 * variant would deliver nothing. React Native's fetch is unaffected.
 */
function browserFetch(): { fetch?: typeof fetch } {
  return Platform.OS === 'web' ? { fetch: fetch.bind(globalThis) } : {};
}

/**
 * Ground truth for the experiment: sent immediately and awaited while the
 * shopper waits, independent of either variant's delivery path. Comparing it
 * with the SDK-tracked `purchase` event shows how many purchases each
 * variant failed to record.
 */
export async function recordGroundTruth(
  config: AppConfig,
  session: Session,
  value: number
): Promise<boolean> {
  const body = JSON.stringify({
    events: [
      {
        event: GROUND_TRUTH_EVENT,
        feature_name: null,
        identifier: session.userId,
        value: String(value),
        traits: null,
        metadata: { variant: session.variant },
        timestamp: Date.now(),
      },
    ],
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${config.eventsApiUrl}v1/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Environment-Key': config.environmentKey,
        },
        body,
        signal: controller.signal,
      });
      if (response.ok) {
        return true;
      }
    } catch {
      // Retry below.
    } finally {
      clearTimeout(timer);
    }
    await new Promise<void>((resolve) =>
      setTimeout(() => resolve(), 500 * attempt)
    );
  }
  return false;
}
