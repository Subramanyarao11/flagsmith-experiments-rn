# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-11-29

First release.

### Added

- `createDurableEvents({ storage })`: a `fetch` for `flagsmith.init` that saves every experiment event batch before acknowledging it to the SDK, then delivers it with retries (exponential backoff with full jitter), following Flagsmith's SDK rules for which statuses to retry or drop.
- `attach(flagsmith)`:
  - saves each event as soon as `trackEvent` or `getExperimentFlag` records it (write-through, on by default);
  - persists the SDK's buffer when the app leaves the foreground;
  - delivers when the app returns, and on start delivers events from earlier sessions.
- `flush()`, `setEnabled()`, `getQueuedEventCount()`, `subscribe()` and `dispose()`.
- Storage adapters: `mmkvStorage` (react-native-mmkv v3 and v4), `webStorage` (localStorage) and `memoryStorage`. AsyncStorage and `expo-sqlite/kv-store` work directly.
- `@subramanyarao11/flagsmith-experiments-rn/react`: the `useDurableEvents()` hook and `<ExperimentDebugPanel />`, which never records exposures.
- `attach(flagsmith, { netInfo })` delivers as soon as the network returns; in a browser it listens to `online`.
- Web support: works with Flagsmith's web SDK (`@flagsmith/flagsmith`), with `webAppState()` and `webConnectivity()` for page lifecycle and connectivity. `react-native` and the Flagsmith SDK are optional peers.
- `@subramanyarao11/flagsmith-experiments-rn/background`: `registerBackgroundDelivery()`, `unregisterBackgroundDelivery()` and `defineBackgroundDelivery()` deliver the queue from an Expo background task, including on a cold background launch. `expo-task-manager` and `expo-background-task` are optional peers.

[Unreleased]: https://github.com/Subramanyarao11/flagsmith-experiments-rn/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Subramanyarao11/flagsmith-experiments-rn/releases/tag/v0.1.0
