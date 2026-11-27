# Purchase kill test (local Android emulator)

1. Start and seed local Flagsmith as described in [Self-hosted Flagsmith](../../selfhost/README.md). Use the seeded SDK key in the ignored `example/.env`. Set `EXPO_PUBLIC_FLAGSMITH_API_URL=http://10.0.2.2:8000/api/v1/` and `EXPO_PUBLIC_FLAGSMITH_EVENTS_URL=http://10.0.2.2:8001/api/`.
2. Install Maestro and launch an Android emulator. Install the example as a native app with bundled JS and cleartext access to the local endpoints. For a standalone build, enable cleartext only in the ignored local build (e.g. the generated Android manifest's `application` attribute `android:usesCleartextTraffic="true"`). Do not use the shared Render instance.
3. Start the local event relay from the repo root and leave it running:

   ```sh
   node scripts/e2e/purchase-relay.mjs
   ```

4. In another terminal at the repo root, run the flow twice, sequentially:

   ```sh
   output_dir=$(mktemp -d)
   maestro test --test-output-dir "$output_dir/stock" --env VARIANT=stock example/.maestro/kill-after-purchase.yaml
   maestro test --test-output-dir "$output_dir/durable" --env VARIANT=durable example/.maestro/kill-after-purchase.yaml
   ```

The flow samples fresh shoppers until the debug panel confirms an enrolled shopper on the requested delivery mode. It captures the shopper ID, starts recording, then cold starts the same shopper so the panel inspection doesn't consume the stock SDK's first 10-second flush interval. Maestro's `stopApp` force-stops the app. Both relaunches preserve storage, and the flow checks that the shopper ID is unchanged after the purchase kill. Maestro saves the recording locally in each output directory.

Both runs leave the app open about two seconds after the purchase confirmation and for at least 15 seconds after relaunch. The durable SDK normally flushes after one second, so the relay returns HTTP 503 for that shopper's `purchase` batches until the app has stopped. It does not retain those batches and it forwards `purchase_confirmed` immediately. Stock traffic is forwarded normally. This isolates recovery from a failed delivery without changing the app or the experiment.

The relay queries the local Postgres table `public.experimentation_sdkexperimentationevent` by shopper ID and fails the flow if the counts differ from these expectations:

| Variant | Before relaunch: purchase / purchase_confirmed | After relaunch: purchase / purchase_confirmed |
| ------- | ---------------------------------------------- | --------------------------------------------- |
| Stock   | 0 / 1                                          | 0 / 1                                         |
| Durable | 0 / 1                                          | 1 / 1                                         |
