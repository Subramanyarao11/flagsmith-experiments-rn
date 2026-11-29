/**
 * Simulates shopper sessions against a real Flagsmith instance to measure how
 * many purchases each event-delivery variant fails to record.
 *
 * Every shopper runs the real @flagsmith/react-native SDK exactly like the
 * example app: a probe reads the `event_delivery` variant, then the SDK starts
 * with that variant's configuration (stock: SDK defaults; durable: this
 * package with a 1 s flush and attach()). Shoppers buy at the same rate in
 * both groups and then leave the app in one of four ways. "Killing" the app
 * drops the SDK without a flush, and any request still in flight is lost.
 * Ground truth is counted locally and sent as `purchase_confirmed`.
 *
 * Usage (see scripts/simulate/README.md):
 *   FLAGSMITH_API_URL=http://localhost:8000 FLAGSMITH_ENVIRONMENT_KEY=... yarn simulate
 */
import { createFlagsmithInstance } from '@flagsmith/react-native';
import {
  createDurableEvents,
  DEFAULTS,
  type AppStateLike,
  type FetchInit,
  type FetchLike,
  type StorageAdapter,
} from '../../src/index';

type Variant = 'stock' | 'durable';
type Exit = 'stay' | 'swipe' | 'suspend' | 'offline';

const EXITS: Record<Exit, string> = {
  stay: 'stays 15 s, then backgrounds and is closed',
  swipe: 'swiped away from the app switcher 1-6 s after buying',
  suspend:
    'sent to the background 1-4 s after buying, then suspended and killed',
  offline: 'goes offline at checkout, swiped away 2-8 s later',
};

// ---------- configuration ----------

const flag = (name: string, fallback: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? (process.argv[index + 1] ?? fallback) : fallback;
};

const BASE = (process.env.FLAGSMITH_API_URL ?? '').replace(/\/+$/, '');
const ENV_KEY = process.env.FLAGSMITH_ENVIRONMENT_KEY ?? '';
if (!BASE || !ENV_KEY) {
  console.error(
    'Set FLAGSMITH_API_URL (for example http://localhost:8000) and FLAGSMITH_ENVIRONMENT_KEY.'
  );
  process.exit(2);
}
const API = `${BASE}/api/v1/`;
const EVENTS_API = `${BASE}/api/`;
const SHOPPERS = Number(flag('shoppers', '200'));
const CONCURRENCY = Number(flag('concurrency', '25'));
const BUY_RATE = Number(flag('buy-rate', '0.6'));
// A real difference in behaviour, for exercising a ship decision. Defaults to
// the same rate, so variants differ only in how events are delivered.
const DURABLE_BUY_RATE = Number(flag('durable-buy-rate', String(BUY_RATE)));
const RELAUNCH_RATE = Number(flag('relaunch-rate', '0.5'));
// Time between opening the app and buying. Long enough that purchases land
// at random points in the stock SDK's 10 s flush cycle.
const BROWSE_MIN_S = Number(flag('browse-min', '5'));
const BROWSE_MAX_S = Number(flag('browse-max', '40'));
const SEED = Number(flag('seed', '1'));
const MIX: Record<Exit, number> = {
  stay: Number(flag('mix-stay', '0.35')),
  swipe: Number(flag('mix-swipe', '0.35')),
  suspend: Number(flag('mix-suspend', '0.15')),
  offline: Number(flag('mix-offline', '0.15')),
};
const RUN_ID = flag('run-id', Date.now().toString(36));

// Seeded PRNG (mulberry32). Each shopper gets its own stream derived from the
// seed and its index, so their choices do not depend on how concurrent
// sessions interleave, and a run can be repeated.
type Random = () => number;
/* eslint-disable no-bitwise */
const seededRandom = (seed: number): Random => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const shopperRandom = (index: number): Random =>
  seededRandom(Math.imul(SEED, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b));
/* eslint-enable no-bitwise */
const between = (random: Random, min: number, max: number) =>
  min + random() * (max - min);
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(() => resolve(), ms));
const pickExit = (random: Random): Exit => {
  const total = Object.values(MIX).reduce((a, b) => a + b, 0);
  let roll = random() * total;
  for (const [exit, weight] of Object.entries(MIX) as Array<[Exit, number]>) {
    roll -= weight;
    if (roll <= 0) {
      return exit;
    }
  }
  return 'stay';
};

// ---------- what the server acknowledged ----------

interface Tally {
  shoppers: number;
  exposures: number;
  purchasesTrue: number;
  purchasesRecorded: number;
  /** Durable only: purchases persisted on a device that never relaunched. */
  purchasesQueued: number;
}
const emptyTally = (): Tally => ({
  shoppers: 0,
  exposures: 0,
  purchasesTrue: 0,
  purchasesRecorded: 0,
  purchasesQueued: 0,
});
const byVariant: Record<Variant, Tally> = {
  stock: emptyTally(),
  durable: emptyTally(),
};
const byExit = new Map<string, Tally>();
const tallyFor = (variant: Variant, exit: Exit) => {
  const key = `${variant}/${exit}`;
  if (!byExit.has(key)) {
    byExit.set(key, emptyTally());
  }
  return byExit.get(key)!;
};
const shopperInfo = new Map<string, { variant: Variant; exit: Exit }>();

function countAccepted(body: unknown) {
  if (typeof body !== 'string') {
    return;
  }
  const events = (JSON.parse(body) as { events?: unknown[] }).events ?? [];
  for (const raw of events) {
    const event = raw as { event?: string; identifier?: string };
    const info = event.identifier && shopperInfo.get(event.identifier);
    if (!info) {
      continue;
    }
    if (event.event === '$flag_exposure') {
      byVariant[info.variant].exposures += 1;
      tallyFor(info.variant, info.exit).exposures += 1;
    } else if (event.event === 'purchase') {
      byVariant[info.variant].purchasesRecorded += 1;
      tallyFor(info.variant, info.exit).purchasesRecorded += 1;
    }
  }
}

// ---------- a simulated device ----------

class MemoryStorage implements StorageAdapter {
  private data = new Map<string, string>();
  async getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  async setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  async removeItem(key: string) {
    this.data.delete(key);
  }
}

/** One app process on the device. Killing it voids every request it makes. */
class AppProcess {
  alive = true;
  constructor(private readonly device: Device) {}

  readonly fetch: FetchLike = async (input: string, init?: FetchInit) => {
    if (!this.alive) {
      throw new TypeError('app was killed');
    }
    if (!this.device.online) {
      throw new TypeError('Network request failed');
    }
    const response = await fetch(input, init as RequestInit);
    // Counted even if the process died meanwhile: the server stored it.
    if (
      /\/v1\/events\/?$/.test(input) &&
      response.status >= 200 &&
      response.status < 300
    ) {
      countAccepted(init?.body);
    }
    return response;
  };
}

class Device {
  online = true;
  readonly storage = new MemoryStorage();
}

function fakeAppState() {
  let listener: ((state: string) => void) | null = null;
  const appState: AppStateLike = {
    currentState: 'active',
    addEventListener: (_type, next) => {
      listener = next;
      return { remove: () => (listener = null) };
    },
  };
  return { appState, emit: (next: string) => listener?.(next) };
}

async function recordGroundTruth(identifier: string, variant: Variant) {
  // Sent outside both delivery paths, always online: it is the reference.
  await fetch(`${EVENTS_API}v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Environment-Key': ENV_KEY,
    },
    body: JSON.stringify({
      events: [
        {
          event: 'purchase_confirmed',
          feature_name: null,
          identifier,
          value: '49',
          traits: null,
          metadata: { variant, source: 'simulator' },
          timestamp: Date.now(),
        },
      ],
    }),
  }).catch(() => undefined);
}

async function countQueuedPurchases(storage: StorageAdapter) {
  const raw = await storage.getItem(DEFAULTS.storageKey);
  if (!raw) {
    return 0;
  }
  const { batches = [] } = JSON.parse(raw) as {
    batches?: Array<{ events: Array<{ event?: string }> }>;
  };
  return batches
    .flatMap((batch) => batch.events)
    .filter((event) => event.event === 'purchase').length;
}

async function runShopper(index: number) {
  const identifier = `sim_${RUN_ID}_${index}`;
  const random = shopperRandom(index);
  const exit = pickExit(random);
  // Drawn here, compared once the variant is known, so seeded runs repeat.
  const buyRoll = random();
  const browseMs = between(random, BROWSE_MIN_S * 1000, BROWSE_MAX_S * 1000);
  const device = new Device();

  // Probe: read the variant without recording an exposure.
  const probeProcess = new AppProcess(device);
  const probe = createFlagsmithInstance();
  await probe.init({
    environmentID: ENV_KEY,
    api: API,
    identity: identifier,
    fetch: probeProcess.fetch,
  });
  const variant: Variant =
    probe.getValue('event_delivery') === 'durable' ? 'durable' : 'stock';
  await probe.close(0);
  const buys = buyRoll < (variant === 'durable' ? DURABLE_BUY_RATE : BUY_RATE);
  shopperInfo.set(identifier, { variant, exit });
  byVariant[variant].shoppers += 1;
  tallyFor(variant, exit).shoppers += 1;

  // The app session.
  const app = new AppProcess(device);
  const lifecycle = fakeAppState();
  const durable =
    variant === 'durable'
      ? createDurableEvents({ storage: device.storage, fetch: app.fetch })
      : null;
  const sdk = createFlagsmithInstance();
  await sdk.init({
    environmentID: ENV_KEY,
    api: API,
    identity: identifier,
    enableEvents: true,
    eventProcessorConfig: {
      eventsApiUrl: EVENTS_API,
      ...(durable ? { flushInterval: 1000 } : {}),
    },
    fetch: durable ? durable.fetch : app.fetch,
  });
  durable?.attach(sdk, { appState: lifecycle.appState });
  sdk.getExperimentFlag('event_delivery');

  await sleep(browseMs);
  if (buys) {
    byVariant[variant].purchasesTrue += 1;
    tallyFor(variant, exit).purchasesTrue += 1;
    sdk.trackEvent('purchase', { value: 49 });
    await recordGroundTruth(identifier, variant);
  }

  // Leaving the app.
  switch (exit) {
    case 'stay':
      await sleep(15_000);
      lifecycle.emit('background');
      await sleep(1000);
      break;
    case 'swipe':
      await sleep(between(random, 1000, 6000));
      lifecycle.emit('inactive');
      await sleep(300);
      break;
    case 'suspend':
      await sleep(between(random, 1000, 4000));
      lifecycle.emit('background');
      await sleep(500);
      break;
    case 'offline':
      device.online = false;
      await sleep(between(random, 2000, 8000));
      lifecycle.emit('inactive');
      await sleep(300);
      break;
  }

  // Killed: nothing more leaves this process.
  app.alive = false;
  durable?.dispose();
  await sdk.close(0).catch(() => undefined);

  // Some shoppers open the app again later, online.
  const relaunches = random() < RELAUNCH_RATE;
  if (!relaunches && durable) {
    const queued = await countQueuedPurchases(device.storage);
    byVariant[variant].purchasesQueued += queued;
    tallyFor(variant, exit).purchasesQueued += queued;
  }
  if (relaunches) {
    device.online = true;
    await sleep(between(random, 1000, 3000));
    if (durable) {
      const relaunched = new AppProcess(device);
      const next = createDurableEvents({
        storage: device.storage,
        fetch: relaunched.fetch,
      });
      await next.flush();
      next.dispose();
    }
  }
}

// ---------- run ----------

const pct = (part: number, whole: number) =>
  whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`;

async function main() {
  console.log(
    `Simulating ${SHOPPERS} shoppers against ${BASE} (run ${RUN_ID}, seed ${SEED}, browse ${BROWSE_MIN_S}-${BROWSE_MAX_S} s, buy rate ${BUY_RATE}${DURABLE_BUY_RATE !== BUY_RATE ? ` (durable ${DURABLE_BUY_RATE})` : ''}, relaunch rate ${RELAUNCH_RATE})`
  );
  let next = 0;
  let failures = 0;
  const started = Date.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < SHOPPERS) {
        const index = next++;
        await runShopper(index).catch((error: unknown) => {
          failures += 1;
          console.error(`shopper ${index} failed:`, error);
        });
      }
    })
  );
  // Let any last deliveries land.
  await sleep(2000);

  console.log(
    `\nDone in ${Math.round((Date.now() - started) / 1000)} s, ${failures} shopper sessions failed to start (not counted).\n`
  );
  console.log(
    '| Variant | Shoppers | Exposures recorded | Purchases (truth) | Purchases recorded | Still queued on device | Purchases lost |'
  );
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const variant of ['stock', 'durable'] as const) {
    const t = byVariant[variant];
    console.log(
      `| ${variant} | ${t.shoppers} | ${t.exposures} (${pct(t.exposures, t.shoppers)}) | ${t.purchasesTrue} | ${t.purchasesRecorded} | ${t.purchasesQueued} | ${pct(t.purchasesTrue - t.purchasesRecorded - t.purchasesQueued, t.purchasesTrue)} |`
    );
  }
  console.log(
    '\nBy how the shopper left the app (purchases recorded / truth):\n'
  );
  console.log('| How they left | stock | durable |');
  console.log('| --- | ---: | ---: |');
  for (const exit of Object.keys(EXITS) as Exit[]) {
    const s = tallyFor('stock', exit);
    const d = tallyFor('durable', exit);
    console.log(
      `| ${EXITS[exit]} | ${s.purchasesRecorded}/${s.purchasesTrue} | ${d.purchasesRecorded}/${d.purchasesTrue} |`
    );
  }
  if (process.argv.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          runId: RUN_ID,
          seed: SEED,
          byVariant,
          byExit: Object.fromEntries(byExit),
        },
        null,
        2
      )
    );
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  }
);
