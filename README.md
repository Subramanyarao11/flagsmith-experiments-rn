# @subramanyarao11/flagsmith-experiments-rn

Durable experiment events for Flagsmith in React Native: events survive app kills, backgrounding and offline sessions. Community package, not affiliated with Flagsmith.

## Why

The official `@flagsmith/react-native` SDK buffers experiment events (exposures and conversions) in memory and sends them every 10 seconds. Since 12.5.0 it retries failed batches, but only while the app is still running. If the app is killed or suspended before a batch reaches the server, those events are gone, and your experiment results under-count whatever happened right before people left the app.

This package hands the SDK a `fetch` that writes each event batch to storage before acknowledging it, then delivers the queue with retries: on the next request, when the app returns to the foreground, and on the next launch.

## Installation

```sh
npm install @subramanyarao11/flagsmith-experiments-rn @flagsmith/react-native @react-native-async-storage/async-storage
```

Requires `@flagsmith/react-native` 12.5.0 or newer. Works in Expo Go, Expo development builds and bare React Native: the package is JavaScript only.

## Usage

```ts
import flagsmith from '@flagsmith/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createDurableEvents } from '@subramanyarao11/flagsmith-experiments-rn';

const durable = createDurableEvents({ storage: AsyncStorage });

await flagsmith.init({
  environmentID: '<client-side environment key>',
  enableEvents: true,
  fetch: durable.fetch,
  // Hand events to the durable queue every second instead of every 10.
  eventProcessorConfig: { flushInterval: 1000 },
});

// Persist the SDK's buffer when the app leaves the foreground, deliver on return.
durable.attach(flagsmith);

await flagsmith.identify('user_42');
const variant = flagsmith.getExperimentFlag('checkout_button');
flagsmith.trackEvent('purchase', { value: 49.99 });
```

Deliver immediately when connectivity returns, for example with NetInfo:

```ts
NetInfo.addEventListener((state) => {
  if (state.isConnected) durable.flush();
});
```

## API

`createDurableEvents(options)` returns:

| Member | Description |
| --- | --- |
| `fetch` | Pass to `flagsmith.init({ fetch })`. Event uploads are persisted and acknowledged; every other request goes to the network. |
| `attach(flagsmith)` | Flushes the SDK to storage when the app goes to the background, delivers on foreground, and starts delivering events left from earlier sessions. Returns a detach function. |
| `flush()` | Deliver the queue now, skipping any backoff wait. |
| `setEnabled(boolean)` / `isEnabled()` | When disabled, event uploads go straight to the network, exactly like the stock SDK. |
| `getQueuedEventCount()` | Events waiting in storage. |
| `subscribe(listener)` | Queue activity (`queued`, `delivered`, `retry_scheduled`, `dropped`, `passthrough`). Returns an unsubscribe function. |
| `dispose()` | Stop timers and listeners. Queued events stay in storage. |

Options: `storage` (required), `fetch`, `enabled`, `maxQueuedEvents` (5000), `maxEventsPerRequest` (500), `maxRequestBytes` (1 MiB), `maxEventAgeMs` (just under 10 days), `requestTimeoutMs` (10 s), `retry.initialDelayMs` (2 s), `retry.maxDelayMs` (5 min), `onEvent`, `storageKey`.

### React

The optional `@subramanyarao11/flagsmith-experiments-rn/react` entry exports `useDurableEvents(durable)` and `<ExperimentDebugPanel />`. The hook returns the queued event count, the latest queue events, and whether durable delivery is enabled. The panel reads the assignment from `flagsmith.getState()` and shows the variant, value, and delivery status, with a button to flush a durable queue. It never calls the exposure-recording `getExperimentFlag()`, so rendering it does not record exposures.

```tsx
import { ExperimentDebugPanel } from '@subramanyarao11/flagsmith-experiments-rn/react';

<ExperimentDebugPanel
  durable={durable}
  flagsmith={flagsmith}
  flagName="checkout_button"
  identity="user_42"
/>
```

## Delivery rules

These match the Flagsmith SDK specification for event delivery:

- 2xx: delivered and removed.
- 408, 429, 502, 503, 504, network errors and timeouts: kept and retried with exponential backoff and full jitter.
- 401 or 403: every queued event for that environment key is dropped.
- 413 on a merged request: batches are retried one at a time; a single batch that is still too large is dropped.
- Any other status, including 500: the batch is dropped.
- Events older than the server accepts (10 days) are dropped before sending. When the queue is full, the oldest events are dropped.

## Limits

- Events still in the SDK's memory buffer when the app is killed outright are lost. A short `flushInterval` and `attach()` keep that window to about a second.
- Delivery happens while the app runs. There is no background task.

## Contributing

- [Development workflow](CONTRIBUTING.md#development-workflow)
- [Sending a pull request](CONTRIBUTING.md#sending-a-pull-request)
- [Code of conduct](CODE_OF_CONDUCT.md)

## License

MIT
