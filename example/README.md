# Example: does event loss bias your experiment?

A one-screen shop that runs a real Flagsmith experiment on its own event delivery. Each shopper is assigned a variant of the multivariate flag `event_delivery`:

| Variant | Event delivery |
| --- | --- |
| `stock` (control) | `@flagsmith/react-native` exactly as shipped: in-memory buffer, 10 s flush |
| `durable` | This package: events persisted to AsyncStorage, 1 s flush, flush on background, delivery on next launch |

Tapping **Buy now** records two events:

- `purchase`, through the variant's delivery path. This is the experiment's primary metric.
- `purchase_confirmed`, sent immediately and awaited before the thank-you screen, independent of either path. This is the ground truth.

Both variants have the same real purchase rate, so any gap between `purchase` and `purchase_confirmed` within a variant is events lost on the way.

The variant is read with a short-lived probe instance (events off, no exposure) before the real SDK starts, so each group gets its own delivery configuration from the first event.

## Run it

1. Start self-hosted Flagsmith: see [`selfhost/README.md`](../selfhost/README.md).
2. Create the flag, metrics and running experiment with the seed script (safe to rerun):

   ```sh
   export FLAGSMITH_API_URL=http://localhost:8000
   export FLAGSMITH_ADMIN_EMAIL=you@example.com
   read -rs FLAGSMITH_ADMIN_PASSWORD && export FLAGSMITH_ADMIN_PASSWORD
   sh selfhost/scripts/seed.sh   # prints the client-side environment key
   ```

   It creates the multivariate flag `event_delivery` (control `stock`, variant `durable`), metrics on `purchase` and `purchase_confirmed`, and a 50/50 experiment, then starts it. To do it by hand or with a coding agent instead, see [`skills/flagsmith-experiment`](../skills/flagsmith-experiment).
3. Configure and start the app:

   ```sh
   cp example/.env.example example/.env   # set the environment key and API URL
   yarn
   yarn example start
   ```

   Open it in Expo Go on a simulator or phone. The package is JavaScript only, so no development build is needed.

**Show experiment details** at the bottom shows the shopper ID, variant, queue activity, and a button to start over as a new shopper.

## Share it as a web app

The same app runs in any phone browser, which is the easiest way to get testers: they open a link, nothing to install. Event persistence uses the browser's storage, and leaving the tab counts as going to the background.

On Render, create a **Static Site** from this repository with:

| Setting | Value |
| --- | --- |
| Build command | `yarn install --immutable && yarn example build:web` |
| Publish directory | `example/dist` |
| `EXPO_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY` | your client-side environment key |
| `EXPO_PUBLIC_FLAGSMITH_API_URL` | `https://<your-flagsmith-host>/api/v1/` |

The variables are read at build time, so redeploy after changing them. Flagsmith allows browser requests from any origin on the SDK endpoints, so no CORS setup is needed.

## Try the difference yourself

Buy, then within a few seconds swipe the app away. Do it once as a `stock` shopper and once as a `durable` shopper (start as a new shopper until you get each). In the Flagsmith experiment results, the `stock` purchase is missing while its `purchase_confirmed` is there; the `durable` purchase arrives.
