# Session simulator

Measures how many purchases each event-delivery variant fails to record, by running many simulated shoppers against a real Flagsmith instance with the example's experiment (`event_delivery`: `stock` vs `durable`).

Each shopper runs the real `@flagsmith/react-native` SDK, configured exactly like the example app:

- **stock**: the SDK as shipped (10 s flush, in-memory buffer).
- **durable**: this package (`createDurableEvents`, 1 s flush, `attach()`).

A shopper opens the app, browses for 5–40 s, buys with probability 0.6 (the same in both groups), then leaves the app in one of four ways:

| Exit | Share | What happens |
| --- | ---: | --- |
| stay | 35% | Stays 15 s, then backgrounds and is closed |
| swipe | 35% | Opens the app switcher 1–6 s after buying (`inactive`), then swipes the app away |
| suspend | 15% | Goes to the background 1–4 s after buying and is suspended, then killed by the OS |
| offline | 15% | Loses connection at checkout, swipes the app away 2–8 s later |

"Killing" the app drops the SDK without a flush; requests still in flight are lost. Half the shoppers reopen the app later while online, which is when the durable queue delivers what it saved. Ground truth is counted locally and also sent as `purchase_confirmed`, outside both delivery paths.

Only events the server acknowledged (2xx) count as recorded.

## Run it

```sh
export FLAGSMITH_API_URL=http://localhost:8000        # no trailing /api/v1
export FLAGSMITH_ENVIRONMENT_KEY=<client-side key of an environment seeded with selfhost/scripts/seed.sh>
yarn simulate --shoppers 400 --concurrency 60 --seed 11
```

Options: `--shoppers`, `--concurrency`, `--seed`, `--buy-rate`, `--durable-buy-rate` (defaults to `--buy-rate`; set it higher to simulate a real difference in behaviour, as in the experiment agent's ship demo), `--relaunch-rate`, `--browse-min`, `--browse-max` (seconds), `--mix-stay`, `--mix-swipe`, `--mix-suspend`, `--mix-offline` (weights), `--run-id`, `--json`.

The simulated identities (`sim_<run-id>_<n>`) enter the experiment like real users. Run it against a separate environment, not the one real testers use.

## Example result

1,000 shoppers (`--shoppers 1000 --concurrency 80 --seed 29`), self-hosted Flagsmith 2.290.0, `@flagsmith/react-native` 12.6.0, 27 Nov 2026. One session failed to start and is not counted.

| Variant | Shoppers | Exposures recorded | Purchases (truth) | Purchases recorded | Still queued on device | Purchases lost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stock | 480 | 451 (94.0%) | 283 | 157 | 0 | 44.5% |
| durable | 519 | 519 (100.0%) | 306 | 282 | 24 | 0.0% |

| How they left | stock | durable |
| --- | ---: | ---: |
| stays 15 s, then backgrounds and is closed | 101/101 | 116/116 |
| swiped away 1–6 s after buying | 37/90 | 97/97 |
| backgrounded 1–4 s after buying, then suspended and killed | 19/55 | 48/48 |
| offline at checkout, swiped away 2–8 s later | 0/37 | 21/45 |

"Still queued" purchases are saved on devices that had not reopened the app when the run ended; they are sent on the next launch.

### What Flagsmith concluded

The same run, analysed by Flagsmith Experimentation (experiment results after a refresh):

| Metric | stock | durable | Flagsmith's result for durable |
| --- | ---: | ---: | --- |
| `purchase`, as recorded by the SDK | 158 from 451 exposed | 282 from 519 exposed | lift +55% (interval +32% to +78%), chance to win > 99.99% |
| `purchase_confirmed`, ground truth | 269 from 451 exposed | 306 from 519 exposed | lift −1% (interval −11% to +9%), chance to win 41% |

Shoppers bought equally in both groups, but the experiment declares a decisive winner on recorded purchases, because the stock SDK lost them. Exposures are skewed too: 451 against 519 on a 50/50 split is a sample ratio mismatch (chi-square p = 0.03), which Flagsmith did not report (`srm_p_value` was null, [Flagsmith#9128](https://github.com/Flagsmith/flagsmith/issues/9128)). The server counted one more stock purchase than the simulator saw acknowledged, most likely a request that succeeded after its response was lost when the app was killed.

Each shopper draws from its own random stream derived from the seed and its index, so the same seed gives the same shoppers. Variant assignment comes from Flagsmith and depends on the run ID.

## What this does and does not show

- The overall loss rate depends on the exit mix, which is an assumption. The per-exit table does not: it shows that the stock SDK records a purchase only if its 10 s timer fires before the app dies, while the durable queue persists it within about a second or as soon as the app leaves the foreground.
- The stock group also loses exposures, which skews the experiment's sample ratio.
- It runs in Node, not on a phone. Real devices add OS-specific suspension behaviour; the example app is the on-device check.
