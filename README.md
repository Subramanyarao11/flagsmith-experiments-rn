# flagsmith-experiments-rn

Reliable Flagsmith experiments on mobile. A React Native package that stops experiment events from being lost when people close the app, an Agent Skill that runs a whole experiment with the Flagsmith CLI, and a self-hosted starter to try both. Community project, not affiliated with Flagsmith.

**Demo video (2:34):** [youtu.be/55J6FU67Vf4](https://youtu.be/55J6FU67Vf4)

**Try it:** the [live shop](https://flagsmith-experiments-rn.onrender.com) runs the experiment below against a self-hosted Flagsmith. Buy something, then close the tab.

## The problem

Flagsmith Experimentation decides a winner from two kinds of events: an exposure when someone sees a variant, and a conversion when they do the thing you care about. The official `@flagsmith/react-native` SDK (12.6.0) keeps both in memory and sends them every 10 seconds. Since 12.5.0 it retries failed batches, but only while the app is still running.

On a phone, the app usually is not still running. People buy something and swipe the app away, switch to another app and get suspended, or lose signal at checkout. Every event still in memory at that moment is gone, so the experiment under-counts exactly the moments you are testing. The same gap was reported for the web SDK during this hackathon ([flagsmith-js-client#445](https://github.com/Flagsmith/flagsmith-js-client/issues/445)).

**Why not just lower the flush interval?** Any interval still loses whatever was tracked in the last seconds before a kill, and offline sessions lose everything. The package saves each event when it is tracked and delivers it on the next launch if the app dies first.

## Measured

`yarn simulate` runs simulated shoppers against a real self-hosted Flagsmith with the real SDK, half on the stock SDK and half on this package. Everyone buys at the same rate; only how they leave the app differs. 1,000 shoppers, Flagsmith 2.290.0, SDK 12.6.0:

![Purchases recorded by Flagsmith, by how the shopper left the app: the stock SDK records 41% of purchases from shoppers who swipe the app away soon after buying and none from shoppers who were offline, while the package records or saves all of them.](docs/purchases-recorded.svg)

| How the shopper left the app | Stock SDK: purchases recorded | With this package |
| --- | ---: | ---: |
| Stayed 15 s, then backgrounded | 101 / 101 | 116 / 116 |
| Swiped away 1–6 s after buying | **37 / 90** | **97 / 97** |
| Backgrounded 1–4 s after buying, then suspended and killed | **19 / 55** | **48 / 48** |
| Offline at checkout, swiped away 2–8 s later | **0 / 37** | 21 / 45, and 24 saved on the phone for its next launch |
| **All shoppers** | **157 / 283 (44.5% lost)** | **282 / 306, 24 pending, 0 lost** |

The overall rate depends on how many people leave each way; the per-row numbers do not. Method and caveats: [`scripts/simulate/README.md`](scripts/simulate/README.md).

**What Flagsmith concluded from the same run.** Shoppers bought equally in both groups, and Flagsmith's own analysis agrees on the ground-truth metric. On the purchases the SDK recorded, it declares a decisive winner:

| Metric | Stock SDK | With this package | Flagsmith's result |
| --- | ---: | ---: | --- |
| `purchase`, as recorded by the SDK | 158 | 282 | **+55% lift** (interval +32% to +78%), **> 99.99% chance to win** |
| `purchase_confirmed`, ground truth | 269 | 306 | −1% lift (interval −11% to +9%), 41% chance to win: no real difference |
| Shoppers counted as exposed | 451 of 480 | 519 of 519 | a 50/50 split counted as 451 vs 519: sample ratio mismatch, p = 0.03 |

In other words, with the stock SDK on mobile, an experiment can pick a winner, or miss one, because of how people close the app.

<img src="docs/flagsmith-results.png" width="720" alt="Flagsmith's experiment page for the simulated run: '> 99% Winner Probability Confirmed. durable is outperforming Control by +55.1%. Consider rolling out durable to all users.' Exposures 451 for Control and 519 for durable, credible interval 32.1% to 78.1%.">

*Flagsmith's experiment page for that run (self-hosted 2.290.0, simulated shoppers). The "winner" is only the events the stock SDK lost.*

**Catching it in your own experiments.** The Agent Skill checks for this. Give `results.sh` a ground-truth metric that records the same action server side, and it compares how many of those conversions arrived as SDK events in each variant. On the same run:

```text
$ sh skills/flagsmith-experiment/scripts/results.sh event_delivery
RECOMMEND durable: 100% chance to beat control, lift +55.1%

$ sh skills/flagsmith-experiment/scripts/results.sh event_delivery --truth purchase_confirmed
DELIVERY FAIL share of purchase_confirmed conversions with a purchase event: control 58.7% (158/269), durable 92.2% (282/306); variants deliver different shares of their events (z=9.4), so the purchase lift is biased
RECOMMEND wait: variants lose different shares of their events, so the lift reflects delivery, not behaviour; fix event delivery (run doctor.sh --app), then restart the experiment
```

The check applies to any Flagsmith experiment, mobile or not, whenever a variant changes how reliably events are sent: a slower screen, an extra redirect, a different SDK setup.

### Live experiment

The example shop runs this comparison as a real Flagsmith experiment with real people: the multivariate flag `event_delivery` puts each shopper on `stock` or `durable`, `purchase` is the primary metric, and `purchase_confirmed` is ground truth sent outside both delivery paths.

**Status on 29 Nov, 11:12 UTC: too little traffic to judge.** We restarted the experiment on 28 Nov at 12:58 UTC after fixing a web bug that stopped the stock variant from sending any events ([flagsmith-js-client#447](https://github.com/Flagsmith/flagsmith-js-client/pull/447)). Since then Flagsmith has recorded 2 exposures, both `durable`, and no purchases. That is too few for a result, and we don't report one. The [experiment agent](#experiment-agent) reviewed it the same day and held back: "investigate", nothing to ship ([issue #36](https://github.com/Subramanyarao11/flagsmith-experiments-rn/issues/36)). The measured numbers in this README come from the simulator runs above, captioned as simulated.

## What is in this repository

| Path | What it is | Track |
| --- | --- | --- |
| [`src/`](src) | `@subramanyarao11/flagsmith-experiments-rn`: persists every event batch before acknowledging it to the SDK, then delivers with retries; plus a React hook and debug panel | 03 |
| [`example/`](example) | Expo shop app running the live experiment, also deployable as a web app | 01, 03 |
| [`skills/flagsmith-experiment/`](skills/flagsmith-experiment) | Agent Skill: preflight, plan, apply, instrument, doctor, results, ship, with a human approving every change | 04, 02 |
| [`.github/workflows/experiment-agent.yml`](.github/workflows/experiment-agent.yml) | Experiment agent: a daily GitHub Action that reviews the live experiment with the skill and Codex, and ships a winner only after a human approves | 02 |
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
| Impact | The stock SDK lost 44.5% of purchases (126 of 283) in a simulated 1,000-shopper run and skewed the sample ratio; with the package, none were lost (24 were still queued on the device for the next launch). Flagsmith's own analysis shows a +55% "lift" that is purely lost events |
| Creativity | An experiment whose subject is the reliability of experiments; mobile-specific checks no other tool makes, and a delivery check that catches a winner made of lost events |
| Track 01: real test | Simulated traffic, which the rules allow: 1,000 shoppers on the real SDK against self-hosted Flagsmith, with a ground-truth metric, guardrail and sample-ratio check. Hypothesis: with equal real purchase rates, stock vs durable delivery changes the measured rate. Flagsmith's +55% "lift" does not appear in ground truth. The live shop has had 2 exposures, so no live result is claimed |
| Track 03: open source | Self-hosted, Render Blueprint, seed script, reusable npm package with an Expo example |
| Track 02: AI agent | The [experiment agent](#experiment-agent) reviews the live experiment every day: the skill's scripts read Flagsmith, Codex judges read-only with no network and never receives the Flagsmith key, a fixed gate lets it only hold a ship back, and shipping waits for a required reviewer in GitHub. On the 1,000-shopper run it answered "investigate" and cited the 58.7% vs 92.2% delivery gap, using 1,425 output tokens. On a simulated demo environment it recommended a winner and shipped it only after a human approved the run ([issue #42](https://github.com/Subramanyarao11/flagsmith-experiments-rn/issues/42)) |
| Track 04: whole job, safely | Seven steps from request to shipped winner; dry-run plans, no `--yes`, production needs the exact environment name |
| Track 04: token efficiency | Diagnosing a broken experiment: 1,588 output tokens with the skill against 5,054 without, and the skill found more. The run shown in the demo video (one diagnosis turn: three faults found, fixes proposed, nothing changed) used 2,189 output tokens; a full request-to-results setup run used 5,655. In Codex, the same diagnosis took 45% less input and half the shell commands (23 vs 47) ([method and full tables](skills/flagsmith-experiment/README.md#token-use)) |
| Upstream contributions | Six contributions to Flagsmith for gaps met while building, each with measurements. All are open and awaiting review (none merged as of 29 Nov): web SDK events lost when a tab closes ([flagsmith-js-client#446](https://github.com/Flagsmith/flagsmith-js-client/pull/446): 0/16 → 16/16 in Chrome); web events never sent with the browser's own `fetch` ([#447](https://github.com/Flagsmith/flagsmith-js-client/pull/447): 0/8 → 8/8); iOS ([flagsmith-ios-client#134](https://github.com/Flagsmith/flagsmith-ios-client/pull/134): 0/2 → 2/2 on the simulator); Android ([flagsmith-kotlin-android-client#112](https://github.com/Flagsmith/flagsmith-kotlin-android-client/pull/112): 0/16 → 16/16 on the emulator); ~3 s self-hosted SDK requests from Postgres JIT ([flagsmith#9142](https://github.com/Flagsmith/flagsmith/pull/9142): 1,899 ms → 0.57 ms); and an SDK spec proposal for lifecycle flushing ([sdk-spec#29](https://github.com/Flagsmith/sdk-spec/issues/29)) |
| Developer tools | `<ExperimentDebugPanel />` and `useDurableEvents()` show assignment and queue activity in the app without recording exposures; the skill's doctor checks an app's code with no server |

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

// Save each event as soon as it is tracked, persist on background, deliver on return.
durable.attach(flagsmith);
```

Requires `@flagsmith/react-native` 12.5.0 or newer. JavaScript only, so it works in Expo Go, Expo development builds and bare React Native. To deliver as soon as connectivity returns, pass NetInfo: `durable.attach(flagsmith, { netInfo: NetInfo })` (browsers use the `online` event without it).

### Use it in a web app

The same package works with Flagsmith's web SDK (`@flagsmith/flagsmith` 12.5.0 or newer) in any browser app, with no React Native installed. `attach()` follows the page lifecycle there: it saves on `visibilitychange` and `pagehide`, and delivers when the page is shown again.

```ts
import flagsmith from '@flagsmith/flagsmith';
import { createDurableEvents, webStorage } from '@subramanyarao11/flagsmith-experiments-rn';

const durable = createDurableEvents({ storage: webStorage() }); // localStorage
await flagsmith.init({ environmentID: '<client-side environment key>', enableEvents: true, fetch: durable.fetch });
durable.attach(flagsmith);
```

Measured in Chrome with the published `@flagsmith/flagsmith` 12.6.0 against self-hosted Flagsmith, closing the tab right after a purchase (300 ms network latency):

| | Purchases recorded |
| --- | ---: |
| Web SDK alone (with no added latency and with 300 ms) | 0 / 16 |
| With this package | 8 / 8 |
| With this package, offline at purchase, visitor returns later | 6 / 6, no duplicates |
| With this package, offline at purchase, visitor never returns | 0 / 6: nothing can leave an offline tab |

### Run everything locally

Needs Node 24, Docker, and for the skill the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli) and `jq`.

```sh
yarn                                        # Yarn 4 via the committed launcher

# Self-hosted Flagsmith on http://localhost:8000, with generated secrets
cd selfhost && cp .env.example .env
for v in POSTGRES_PASSWORD DJANGO_SECRET_KEY WAREHOUSE_CREDENTIALS_SECRET; do
  sed -i.bak "s/^$v=$/$v=$(openssl rand -hex 32)/" .env
done && rm .env.bak
docker compose up -d && cd ..

# Admin user, flag, metrics and a running experiment; prints the environment key
export FLAGSMITH_API_URL=http://localhost:8000
export FLAGSMITH_ADMIN_EMAIL=you@example.com
read -rs FLAGSMITH_ADMIN_PASSWORD && export FLAGSMITH_ADMIN_PASSWORD
sh selfhost/scripts/seed.sh

# The shop in your browser (set the key and http://localhost:8000/api/v1/ in example/.env)
cp example/.env.example example/.env
yarn example start --web

# Simulated shoppers against the same instance
FLAGSMITH_API_URL=http://localhost:8000 FLAGSMITH_ENVIRONMENT_KEY=<key> yarn simulate --shoppers 100
```

On a phone with Expo Go, use your computer's LAN address instead of `localhost` in `example/.env`, since the phone can't reach the computer's `localhost`.

When it works, the shop shows a backpack and **Buy now**; **Show experiment details** shows your variant and the event queue, and the experiment appears under Experiments in the Flagsmith dashboard at http://localhost:8000.

### Use the Agent Skill

```sh
claude plugin marketplace add Subramanyarao11/flagsmith-experiments-rn
claude plugin install flagsmith-experiment@flagsmith-experiments-rn
# or, for other agents:
npx skills add Subramanyarao11/flagsmith-experiments-rn --skill flagsmith-experiment
```

Then ask your agent, for example: "A/B test the checkout button copy, success is the purchase event." Details: [`skills/flagsmith-experiment/README.md`](skills/flagsmith-experiment/README.md).

### Experiment agent

[`experiment-agent.yml`](.github/workflows/experiment-agent.yml) runs the skill on a schedule and reports to a GitHub issue:

1. **Read:** the skill's read-only scripts (`results.sh --truth`, `doctor.sh`, `preflight.sh`) query Flagsmith. Only this step holds the Flagsmith key, and the environment key is masked in its output.
2. **Judge:** Codex ([`openai/codex-action`](https://github.com/openai/codex-action), read-only permission profile, no network) reads that output and the skill's instructions. It returns a report in a fixed schema: `ship`, `wait` or `investigate`, with the numbers and next steps. [Prompt](.github/experiment-agent/prompt.md).
3. **Gate:** [`gate.sh`](.github/experiment-agent/gate.sh) accepts `ship` only when the scripts recommend the same key and no check failed. The agent can hold a ship back; it cannot cause one.
4. **Approve:** the `ship` job runs in the `flagsmith-production` environment, so GitHub waits for a required reviewer. It checks the recommendation again, then runs `ship.sh` and comments the result.

On the 1,000-shopper run from [Measured](#measured), where Flagsmith's dashboard says "consider rolling out durable", the agent answered:

> **Unequal event delivery inflated the purchase lift.** Decision: nothing to ship. The agent recommends investigate. … Of server-confirmed purchases, control recorded 58.7% (158/269) and the variant recorded 92.2% (282/306).

The ship path, end to end, on a separate "Agent demo" environment with 600 simulated shoppers (32.2% vs 39.9% buy rate, delivery check passed): the agent recommended `durable` (96.1% chance to beat control, lift +24.1%), the `ship` job waited for a required reviewer, and after approval it rolled `durable` out to the experiment and completed it ([run](https://github.com/Subramanyarao11/flagsmith-experiments-rn/actions/runs/46250356022), [issue #42](https://github.com/Subramanyarao11/flagsmith-experiments-rn/issues/42)). Run it on another environment with the `environment` input of **Run workflow**.

To use it on your own instance:

- Repository variables: `FLAGSMITH_API_URL`, `FLAGSMITH_PROJECT`, `FLAGSMITH_ENVIRONMENT` (the client-side key), and `FLAGSMITH_CONFIRM_PRODUCTION` with the environment's exact name if it looks like production.
- Repository secrets: `OPENAI_API_KEY`, and `FLAGSMITH_API_KEY` (an organisation Master API key). On plans with role-based access, give the key a role limited to this project; self-hosted without a licence only has admin keys, which is why only the scripts' steps receive it and the agent never does.
- **Settings → Environments → New environment `flagsmith-production`**, with yourself under **Required reviewers**.

Then run it from **Actions → Experiment agent → Run workflow**, or wait for the daily run at 03:30 UTC. Without `FLAGSMITH_API_URL` the workflow does nothing.

## Package API

`createDurableEvents(options)` returns:

| Member | Description |
| --- | --- |
| `fetch` | Pass to `flagsmith.init({ fetch })`. Event uploads are persisted and acknowledged; every other request goes to the network. |
| `attach(flagsmith, options?)` | Saves each event as soon as `trackEvent` or `getExperimentFlag` records it (write-through, on by default; `{ writeThrough: false }` turns it off), flushes the SDK to storage when the app goes to the background, delivers on foreground, and starts delivering events left from earlier sessions. With `{ netInfo }` (or the browser's `online` event), delivers as soon as connectivity returns. Attach before the app keeps references to those methods. Returns a detach function that restores them. |
| `flush()` | Deliver the queue now, skipping any backoff wait. |
| `setEnabled(boolean)` / `isEnabled()` | When disabled, event uploads go straight to the network, exactly like the stock SDK. |
| `getQueuedEventCount()` | Events waiting in storage. |
| `subscribe(listener)` | Queue activity (`queued`, `delivered`, `retry_scheduled`, `dropped`, `passthrough`). Returns an unsubscribe function. |
| `dispose()` | Stop timers and listeners. Queued events stay in storage. |

Options: `storage` (required), `fetch`, `enabled`, `maxQueuedEvents` (5000), `maxEventsPerRequest` (500), `maxRequestBytes` (1 MiB), `maxEventAgeMs` (just under 10 days), `requestTimeoutMs` (10 s), `retry.initialDelayMs` (2 s), `retry.maxDelayMs` (5 min), `onEvent`, `storageKey`.

**Delivery rules**, matching Flagsmith's SDK specification: 2xx is delivered; 408, 429, 502, 503, 504, network errors and timeouts are retried with exponential backoff and full jitter; 401 or 403 drops every queued event for that environment key; a 413 on a merged request retries batches one at a time; any other status, including 500, drops the batch. Events older than the server accepts (10 days) are dropped before sending, and the oldest events go first when the queue is full.

**Limits:** with write-through, an event is in storage one write after it is tracked; a kill during that write (about a millisecond) can still lose it, and MMKV narrows it further because its writes are synchronous. Without `attach()`, events wait for the SDK's `flushInterval`. Delivery happens while the app runs, or in a background task (below) that iOS and Android run when they decide to.

**Cost:** the queue is stored as one value that is rewritten on each save. Saving a batch took about 0.15 ms with a short queue, 1 ms with 1,000 events waiting and 4 ms (p95 9 ms) at the 5,000-event cap, measured in Node on a laptop with file-backed storage. Expect a phone to be slower. Each event takes about 290 bytes, so a full queue is about 1.4 MB; lower `maxQueuedEvents` if storage is tight.

### Storage

`storage` is anything with async `getItem`, `setItem` and optional `removeItem`:

| Store | How |
| --- | --- |
| AsyncStorage | `createDurableEvents({ storage: AsyncStorage })` |
| MMKV (`react-native-mmkv` v3 or v4) | `createDurableEvents({ storage: mmkvStorage(createMMKV()) })`. Synchronous writes, and no 2 MB per-value limit like some Android AsyncStorage versions |
| `expo-sqlite/kv-store` | `import Storage from 'expo-sqlite/kv-store'`, then `createDurableEvents({ storage: Storage })`: a drop-in for AsyncStorage |
| Web (React Native Web) | `createDurableEvents({ storage: webStorage() })`, using `localStorage` |
| Memory only | `memoryStorage()`: survives network failures, not kills. For tests |

`expo-secure-store` is not suitable: it limits values to about 2 KB.

### Background delivery

Events saved before a kill are delivered when the app next opens. To send them without waiting for that, the optional `@subramanyarao11/flagsmith-experiments-rn/background` entry runs delivery from a background task, using `expo-task-manager` and `expo-background-task`:

```sh
npx expo install expo-task-manager expo-background-task
```

```ts
import {
  defineBackgroundDelivery,
  registerBackgroundDelivery,
} from '@subramanyarao11/flagsmith-experiments-rn/background';

durable.attach(flagsmith);
registerBackgroundDelivery(durable); // optional: { taskName, minimumIntervalMinutes }

// At module scope, for launches straight into the background:
defineBackgroundDelivery(() => createDurableEvents({ storage: AsyncStorage }));
```

- Importing the entry defines its task, so import it from a module that loads at startup, not only inside a component. A custom `taskName` is defined when `registerBackgroundDelivery` is called.
- The task calls `durable.flush()` and returns `Failed` if delivery failed and the events stay queued, `Success` otherwise. Calling it again is safe: the task is registered once and delivers the latest instance. `unregisterBackgroundDelivery()` stops it.
- Pass the same `durable` instance the app attaches. A second instance on the same `storageKey` keeps its own copy of the queue and can overwrite the first's writes.
- With `defineBackgroundDelivery` at module scope, the task also works on a cold background launch, when no component mounts and the app's session code never runs: it builds a fresh instance with that factory (use the app's storage and `storageKey`), delivers what earlier sessions queued, and disposes it. It is used only when no instance is registered in that JavaScript context.
- Where background tasks are unavailable (web, the iOS simulator), registering resolves without doing anything. The main entry does not import these modules, so web and Node apps don't need them.

**The OS decides when the task runs.** `minimumIntervalMinutes` is a minimum (15 at least; Expo's default is 12 hours), and iOS may wait hours, often until the device is charging. It does not run after the user force-quits the app on iOS, nor without network or with a low battery. Treat it as a bonus on top of delivery at the next launch, not a guarantee.

What has been tested ([#35](https://github.com/Subramanyarao11/flagsmith-experiments-rn/pull/35)): on an Android 16 emulator, a purchase queued offline in the backgrounded example app reached Flagsmith when the job was forced with `adb shell cmd jobscheduler run -f -n androidx.work.systemjobscheduler <package> 0` (1 of 1, about 0.1 s after the force). The cold-launch path was tested with two separate Node processes sharing storage, not with the OS launching the app. Network reconnect alone did not deliver while the app was in the background, because its JavaScript was paused; that is what the task is for.

### React

The optional `@subramanyarao11/flagsmith-experiments-rn/react` entry exports `useDurableEvents(durable)`, which returns the queued event count, recent queue events and whether durable delivery is on, and `<ExperimentDebugPanel />`, which shows the shopper's variant, whether they are in the experiment, the delivery mode and the queue, with a **Deliver now** button. The panel reads the assignment from `flagsmith.getState()` and never calls `getExperimentFlag()`, so showing it records no exposures.

```tsx
import { ExperimentDebugPanel } from '@subramanyarao11/flagsmith-experiments-rn/react';

<ExperimentDebugPanel durable={durable} flagsmith={flagsmith} flagName="checkout_button" identity={userId} />;
```

Pass `durable={null}` for users on the stock SDK.

## Things we learned about Flagsmith

Found while building, and handled by the skill or the setup:

- A variant without a key records no exposures for any variant, control included ([`references/api.md`](skills/flagsmith-experiment/references/api.md)).
- Before 2.295.0, completing an experiment did not ship anything: its split kept serving ([Flagsmith#9120](https://github.com/Flagsmith/flagsmith/issues/9120)). 2.295.0 asks for a rollout decision on completion. The skill's ship step moves 100% to the winner before completing, which works on either version.
- `srm_p_value` can be null ([Flagsmith#9128](https://github.com/Flagsmith/flagsmith/issues/9128)); the doctor computes its own chi-square test.
- With Postgres JIT on, self-hosted SDK requests can take ~3 s and events time out ([Flagsmith#9132](https://github.com/Flagsmith/flagsmith/issues/9132)). The cause is a `UNION` in the environment lookup whose cost crosses the JIT threshold; we sent a fix ([#9142](https://github.com/Flagsmith/flagsmith/pull/9142)), and our Compose file turns JIT off meanwhile.
- The web SDK sends nothing when a tab closes, and its default `fetch` is an XMLHttpRequest polyfill, so even a `pagehide` flush is cancelled ([flagsmith-js-client#445](https://github.com/Flagsmith/flagsmith-js-client/issues/445)). We sent a fix that uses `keepalive` requests ([#446](https://github.com/Flagsmith/flagsmith-js-client/pull/446)).
- `@flagsmith/react-native` on web (Expo web) never sends experiment events: it calls the browser's `fetch` as a method of its event processor, which browsers reject with "Illegal invocation", and keeps the batch silently. The example binds `fetch` for web; we sent a fix ([flagsmith-js-client#447](https://github.com/Flagsmith/flagsmith-js-client/pull/447)). Our experiment agent found it on its first run against the live shop.
- The CLI reads a host-scoped key variable for self-hosted instances, and a hyphen in the host becomes a double underscore.
- `getExperimentFlag()` deduplicates exposures only until the next flush, so calling it on every render records an exposure after each flush. Call it once when the screen opens; read later values with `getState()` or `getValue()`.
- Self-hosted Flagsmith without a licence allows one project per organisation; the seed script says so and how to proceed.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).

Maintained by [Subramanya Rao](https://subramanya.tech/).

## License

MIT
