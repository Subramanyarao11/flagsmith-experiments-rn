# Purchase kill test (local Android emulator)

1. Start and seed local Flagsmith as described in [Self-hosted Flagsmith](../../selfhost/README.md). Use the seeded SDK key in the ignored `example/.env`. Set `EXPO_PUBLIC_FLAGSMITH_API_URL=http://10.0.2.2:8000/api/v1/` and `EXPO_PUBLIC_FLAGSMITH_EVENTS_URL=http://10.0.2.2:8001/api/`.
2. Install Maestro and launch an Android emulator. Install the example as a native app with bundled JS and cleartext access to the local endpoints. For a standalone build, enable cleartext only in the ignored local build (e.g. the generated Android manifest's `application` attribute `android:usesCleartextTraffic="true"`). Do not use the shared Render instance.
3. Start the local event relay from the repo root in pass-through mode:

   ```sh
   node scripts/e2e/purchase-relay.mjs --no-interference
   ```

4. In another terminal at the repo root, run the flow once per variant:

   ```sh
   output_dir=$(mktemp -d)
   for variant in stock durable; do
     maestro test --test-output-dir "$output_dir/no-interference/$variant" --env MODE=no-interference --env VARIANT="$variant" example/.maestro/kill-after-purchase.yaml
   done
   ```

5. Stop the relay, restart it with `node scripts/e2e/purchase-relay.mjs`, and run the same loop with `checkout-failure` in place of `no-interference`.

The flow samples fresh shoppers until the debug panel confirms an enrolled shopper on the requested delivery mode. It captures the shopper ID, starts recording, then cold starts the same shopper so the panel inspection doesn't consume the stock SDK's first 10-second flush interval. Maestro's `stopApp` force-stops the app. Both relaunches preserve storage, and the flow checks that the shopper ID is unchanged after the purchase kill. Maestro saves the recording locally in each output directory.

Both modes leave the app open about two seconds after the purchase confirmation and for at least 15 seconds after relaunch. In `no-interference`, the relay forwards requests as received. The durable SDK may deliver at its one-second flush; the checkpoints report whether the purchase reached Flagsmith before relaunch. In `checkout-failure`, the network fails for `purchase` delivery at checkout, then the app is killed. The relay returns HTTP 503 for that shopper's `purchase` batches in either variant until the app has stopped. It never retains failed batches and always forwards `purchase_confirmed`.

The relay queries the local Postgres table `public.experimentation_sdkexperimentationevent` by shopper ID and fails the flow if the counts differ from these expectations:

| Mode               | Variant | Before relaunch: purchase / purchase_confirmed | After relaunch: purchase / purchase_confirmed | Blocked attempts |
| ------------------ | ------- | ---------------------------------------------- | --------------------------------------------- | ---------------- |
| `no-interference`  | Stock   | 0 / 1                                          | 0 / 1                                         | 0                |
| `no-interference`  | Durable | 0 or 1 / 1                                     | 1 / 1                                         | 0                |
| `checkout-failure` | Stock   | 0 / 1                                          | 0 / 1                                         | 0                |
| `checkout-failure` | Durable | 0 / 1                                          | 1 / 1                                         | At least 1       |
