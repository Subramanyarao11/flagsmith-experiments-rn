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

Options: `--shoppers`, `--concurrency`, `--seed`, `--buy-rate`, `--relaunch-rate`, `--browse-min`, `--browse-max` (seconds), `--mix-stay`, `--mix-swipe`, `--mix-suspend`, `--mix-offline` (weights), `--run-id`, `--json`.

The simulated identities (`sim_<run-id>_<n>`) enter the experiment like real users. Run it against a separate environment, not the one real testers use.

## Example result

400 shoppers, seed 11, self-hosted Flagsmith 2.290.0, `@flagsmith/react-native` 12.6.0, 27 Nov 2026:

| Variant | Shoppers | Exposures recorded | Purchases (truth) | Purchases recorded | Still queued on device | Purchases lost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| stock | 206 | 193 (93.7%) | 116 | 59 | 0 | 49.1% |
| durable | 194 | 194 (100.0%) | 117 | 109 | 8 | 0.0% |

| How they left | stock | durable |
| --- | ---: | ---: |
| stays 15 s, then backgrounds and is closed | 36/36 | 43/43 |
| swiped away 1–6 s after buying | 14/41 | 45/45 |
| backgrounded 1–4 s after buying, then suspended and killed | 9/19 | 14/14 |
| offline at checkout, swiped away 2–8 s later | 0/20 | 7/15 |

"Still queued" purchases are saved on devices that had not reopened the app when the run ended; they are sent on the next launch.

## What this does and does not show

- The overall loss rate depends on the exit mix, which is an assumption. The per-exit table does not: it shows that the stock SDK records a purchase only if its 10 s timer fires before the app dies, while the durable queue persists it within about a second or as soon as the app leaves the foreground.
- The stock group also loses exposures, which skews the experiment's sample ratio.
- It runs in Node, not on a phone. Real devices add OS-specific suspension behaviour; the example app is the on-device check.
