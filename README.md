# flagsmith-experiments-rn

Reliable Flagsmith experiments on mobile. A React Native package that stops experiment events from being lost when people close the app, an Agent Skill that runs a whole experiment with the Flagsmith CLI, and a self-hosted starter to try both. Community project, not affiliated with Flagsmith.

## The problem

Flagsmith Experimentation decides a winner from two kinds of events: an exposure when someone sees a variant, and a conversion when they do the thing you care about. The official `@flagsmith/react-native` SDK (12.6.0) keeps both in memory and sends them every 10 seconds. Since 12.5.0 it retries failed batches, but only while the app is still running.

On a phone, the app usually is not still running. People buy something and swipe the app away, switch to another app and get suspended, or lose signal at checkout. Every event still in memory at that moment is gone, so the experiment under-counts exactly the moments you are testing. The same gap was reported for the web SDK during this hackathon ([flagsmith-js-client#445](https://github.com/Flagsmith/flagsmith-js-client/issues/445)).

## Measured

`yarn simulate` runs simulated shoppers against a real self-hosted Flagsmith with the real SDK, half on the stock SDK and half on this package. Everyone buys at the same rate; only how they leave the app differs. 400 shoppers, Flagsmith 2.290.0, SDK 12.6.0:

![Purchases recorded by Flagsmith, by how the shopper left the app: the stock SDK records 34% of purchases from shoppers who swipe the app away soon after buying and none from shoppers who were offline, while the package records or saves all of them.](docs/purchases-recorded.svg)

| How the shopper left the app | Stock SDK: purchases recorded | With this package |
| --- | ---: | ---: |
| Stayed 15 s, then backgrounded | 36 / 36 | 43 / 43 |
| Swiped away 1–6 s after buying | **14 / 41** | **45 / 45** |
| Backgrounded 1–4 s after buying, then suspended and killed | **9 / 19** | **14 / 14** |
| Offline at checkout, swiped away 2–8 s later | **0 / 20** | 7 / 15, and 8 saved on the phone for its next launch |
| **All shoppers** | **59 / 116 (49% lost)** | **109 / 117, 8 pending, 0 lost** |

The stock group also lost 6% of its exposures, which skews the experiment's sample ratio. The overall rate depends on how many people leave each way; the per-row numbers do not. Method and caveats: [`scripts/simulate/README.md`](scripts/simulate/README.md).

### Live experiment

The example shop runs this comparison as a real Flagsmith experiment with real people: the multivariate flag `event_delivery` puts each shopper on `stock` or `durable`, `purchase` is the primary metric, and `purchase_confirmed` is ground truth sent outside both delivery paths.

<!-- Filled in on 29 Nov from the Flagsmith results page: shoppers per variant, purchase vs purchase_confirmed per variant, win probability and interval, sample ratio. -->

## What is in this repository

| Path | What it is | Track |
| --- | --- | --- |
| [`src/`](src) | `@subramanyarao11/flagsmith-experiments-rn`: persists every event batch before acknowledging it to the SDK, then delivers with retries | 03 |
| [`example/`](example) | Expo shop app running the live experiment, also deployable as a web app | 01, 03 |
| [`skills/flagsmith-experiment/`](skills/flagsmith-experiment) | Agent Skill: preflight, plan, apply, instrument, doctor, results, ship, with a human approving every change | 04, 02 |
| [`selfhost/`](selfhost) | Docker Compose, a Render Blueprint and an idempotent seed script for self-hosted Flagsmith with Experimentation | 03 |
| [`scripts/simulate/`](scripts/simulate) | The session simulator behind the numbers above | 01 |

## How Flagsmith is used

- **Self-hosted Flagsmith 2.290.0** with Experimentation, storing SDK events in its own Postgres ([`selfhost/`](selfhost)). The live experiment runs on a Render deployment of the same setup.
- **A multivariate flag decides the experiment.** `event_delivery` assigns each shopper `stock` or `durable`, and the app configures event delivery from it before the SDK starts.
- **Experimentation measures it:** exposures via `getExperimentFlag`, conversions via `trackEvent`, a primary metric and a ground-truth metric, Bayesian results in the Flagsmith dashboard.
- **The Flagsmith CLI drives the skill:** `feature create`, `feature variant add --key`, `flag update`, and `flagsmith api` for metrics and the experiment lifecycle, always with `--json --jq` to keep output small.
- **The package wraps the official SDK** through its `fetch` option rather than forking it.

Without Flagsmith there is nothing to measure: no assignment, no exposures, no results.

## Judging criteria and evidence

| Criterion | Evidence |
| --- | --- |
| Use of Flagsmith | Self-hosted Experimentation, a multivariate flag driving the app, CLI-based skill, SDK integration (above) |
| Impact | The stock SDK lost about half of purchases from shoppers who left soon after buying; with the package, none |
| Creativity | An experiment whose subject is the reliability of experiments; mobile-specific checks no other tool makes |
| Track 01: real test | Live experiment with ground truth, guardrail metric and sample-ratio check; simulator for a controlled measurement |
| Track 03: open source | Self-hosted, Render Blueprint, seed script, reusable npm package with an Expo example |
| Track 04: whole job, safely | Seven steps from request to shipped winner; dry-run plans, no `--yes`, production needs the exact environment name |
| Track 04: token efficiency | <!-- Filled in from the with/without-skill comparison. --> |

## Quick start

### Use the package

```sh
npm install @subramanyarao11/flagsmith-experiments-rn @flagsmith/react-native @react-native-async-storage/async-storage
```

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
```

Requires `@flagsmith/react-native` 12.5.0 or newer. JavaScript only, so it works in Expo Go, Expo development builds and bare React Native. Deliver right away when connectivity returns with NetInfo: `NetInfo.addEventListener((s) => s.isConnected && durable.flush())`.

### Run everything locally

Needs Node 24, Docker, and for the skill the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli) and `jq`.

```sh
yarn                                        # Yarn 4 via the committed launcher
cd selfhost && cp .env.example .env         # fill the three secrets: openssl rand -hex 32
docker compose up -d && cd ..               # Flagsmith on http://localhost:8000

export FLAGSMITH_API_URL=http://localhost:8000
export FLAGSMITH_ADMIN_EMAIL=you@example.com
read -rs FLAGSMITH_ADMIN_PASSWORD && export FLAGSMITH_ADMIN_PASSWORD
sh selfhost/scripts/seed.sh                 # flag, metrics and a running experiment; prints the environment key

cp example/.env.example example/.env        # set the key and http://localhost:8000/api/v1/
yarn example start                          # open in Expo Go or a simulator

FLAGSMITH_ENVIRONMENT_KEY=<key> yarn simulate --shoppers 100
```

When it works, the shop shows a backpack and **Buy now**; **Show experiment details** shows your variant and the event queue, and the experiment appears under Experiments in the Flagsmith dashboard at http://localhost:8000.

### Use the Agent Skill

```sh
cp -R skills/flagsmith-experiment ~/.claude/skills/
```

Then ask your agent, for example: "A/B test the checkout button copy, success is the purchase event." Details: [`skills/flagsmith-experiment/README.md`](skills/flagsmith-experiment/README.md).

## Package API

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

**Delivery rules**, matching Flagsmith's SDK specification: 2xx is delivered; 408, 429, 502, 503, 504, network errors and timeouts are retried with exponential backoff and full jitter; 401 or 403 drops every queued event for that environment key; a 413 on a merged request retries batches one at a time; any other status, including 500, drops the batch. Events older than the server accepts (10 days) are dropped before sending, and the oldest events go first when the queue is full.

**Limits:** events still in the SDK's memory when the app is killed outright are lost; a 1 s `flushInterval` and `attach()` keep that window to about a second. Delivery happens while the app runs; there is no background task.

## Things we learned about Flagsmith

Found while building, and handled by the skill or the setup:

- A variant without a key records no exposures for any variant, control included ([`references/api.md`](skills/flagsmith-experiment/references/api.md)).
- Completing an experiment does not ship anything: its split keeps serving ([Flagsmith#9120](https://github.com/Flagsmith/flagsmith/issues/9120)). The skill moves 100% to the winner before completing.
- `srm_p_value` can be null ([Flagsmith#9128](https://github.com/Flagsmith/flagsmith/issues/9128)); the doctor computes its own chi-square test.
- With Postgres JIT on, self-hosted SDK requests can take ~3 s and events time out ([Flagsmith#9132](https://github.com/Flagsmith/flagsmith/issues/9132)); our Compose file turns JIT off.
- The CLI reads a host-scoped key variable for self-hosted instances, and a hyphen in the host becomes a double underscore.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## License

MIT
