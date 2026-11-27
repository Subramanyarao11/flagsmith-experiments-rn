# Instrumenting an app for a Flagsmith experiment

Load this in the Instrument step. Experiments count only **identified** users who were **exposed** through `getExperimentFlag` and later sent the metric's event with **exactly** the same name.

## Find the existing setup

Search for the SDK before writing anything:

```sh
grep -rnE "flagsmith\.init|FlagsmithProvider|createFlagsmithInstance|from ['\"](flagsmith|@flagsmith/)" --include='*.[jt]s' --include='*.[jt]sx' . | grep -v node_modules | head
```

Edit that init. Do not add a second Flagsmith instance. The events API needs `flagsmith` (web) or `@flagsmith/react-native` 12.x with `enableEvents`; check `package.json`, and if the version is older, propose the upgrade in the diff.

## JavaScript, React and React Native (`flagsmith`, `@flagsmith/react-native`)

```ts
await flagsmith.init({
  environmentID: '<client-side environment key>',
  enableEvents: true,
  // Self-hosted only:
  api: '<API_URL>/api/v1/',
  eventProcessorConfig: { eventsApiUrl: '<API_URL>/api/' }, // the SDK appends v1/events
});

// After sign-in, before reading the flag. Anonymous users are not counted.
await flagsmith.identify(user.id);

// Read the experiment flag here (logs one $flag_exposure for enrolled users).
const flag = flagsmith.getExperimentFlag('<feature>');
const variantValue = flag?.value;

// Where the conversion happens. Name must match the metric exactly.
flagsmith.trackEvent('<event>');
// Optional value for sum/mean metrics:
flagsmith.trackEvent('<event>', { value: order.total });
```

React components: `const flag = useExperiment('<feature>')` from `@flagsmith/react-native/react` (React Native 12.6.0) inside `FlagsmithProvider`. For web, check that the installed `flagsmith/react` exports `useExperiment`; otherwise call `getExperimentFlag` from `useFlagsmith()`.

Rules worth checking in the diff:

- `getExperimentFlag` / `useExperiment` replaces `getValue` / `hasFeature` / `useFlags` for this flag only. Reading the flag another way records no exposure.
- It records nothing before flags load from the server, for disabled flags, or for identities not enrolled. Call it where the user actually sees the variant, not at app start.
- `trackEvent` is a no-op without `enableEvents: true`, and needs an identity (current one by default).
- The identifier must survive restarts. A new random ID per launch (`Math.random`, `uuid()` without storing it) makes each launch a new user, inflates exposures and moves people between variants. Use the signed-in user's ID, or generate one once and keep it in AsyncStorage/SecureStore.
- Take the environment key and API URL from the app's existing config or environment variables. Never hardcode an Admin or Master API key in an app.

## React Native: events that survive app kills

The official SDK keeps unsent events in memory for up to `flushInterval` (10 s) and retries since 12.5.0, but never persists them, so events are lost when the app is killed, backgrounded for long, or offline at exit. In this repository's session simulation (`yarn simulate`), the stock SDK lost 49% of purchases and the package below 0%. For React Native apps, suggest the community package [`@subramanyarao11/flagsmith-experiments-rn`](https://github.com/Subramanyarao11/flagsmith-experiments-rn), which persists the queue and redelivers on the next launch. It wraps the official SDK, so the calls above stay the same; follow its README for setup. It is not made by Flagsmith; mention it, do not add it without the user's yes.

## Other SDKs

Server-side and mobile-native SDKs may not expose the events API yet. Check the SDK's changelog for `trackEvent` / exposure support. If missing, the app can POST events itself:

```http
POST <API_URL>/api/v1/events/
X-Environment-Key: <client-side environment key>
Content-Type: application/json

{"events": [
  {"event": "$flag_exposure", "feature_name": "<feature>", "identifier": "<user id>",
   "timestamp": 1764200000000, "value": "<variant key or control>",
   "metadata": {"experiment_id": <id>}},
  {"event": "<event>", "identifier": "<user id>", "timestamp": 1764200000000}
]}
```

The variant key comes from the identity's flags response (`flags[].variant`, and `flags[].metadata.experiment.in_experiment` tells whether the user is enrolled). Answer 202 means accepted, 404 means no warehouse connection for that environment.

## Show, then verify

Show the full diff and wait for approval before writing. After the user has run the app (or tests that hit the server), run `scripts/doctor.sh <feature> --refresh`.
