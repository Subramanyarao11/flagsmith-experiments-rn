---
name: flagsmith-experiment
description: Runs a complete Flagsmith A/B experiment with the Flagsmith CLI. It checks the setup, plans the flag, keyed variants, metric and split, applies them after approval, instruments the app (identify, getExperimentFlag, trackEvent), diagnoses missing results (events, event-name case, exposures, sample ratio, and mobile pitfalls such as lost in-memory events and IDs that change on every launch), reads results, and ships the winner after approval. Use when the user wants to A/B test, run an experiment, or measure a variant or conversion event with Flagsmith, check why a Flagsmith experiment shows no data, or roll out an experiment's winner. Works with Flagsmith Cloud and self-hosted (2.263.0+).
license: MIT
compatibility: Needs the Flagsmith CLI v2 (brew install Flagsmith/tap/flagsmith), jq and a POSIX shell, plus network access to the Flagsmith API.
metadata:
  cli-version: "2.0.0"
  verified-against: "Flagsmith 2.290.0"
---

# Flagsmith experiment

Takes an experiment from "I want to test X" to a shipped winner in seven steps (ask, preflight, plan, apply, instrument, doctor, results and ship), with the user's approval before every change. Run the scripts as `sh <skill-dir>/scripts/<name>.sh` from the user's project and read their output lines (`FAIL`, `WARN`, `PLAN`, `RESULT`, `DONE`, `HUMAN`, `NEXT`, `EXPERIMENT`, `SUMMARY`, `RECOMMEND`) instead of calling the API yourself.

## Safety rules

- **No write without an approved plan.** Show the `--dry-run` output, wait for a clear yes, then run the same command without `--dry-run`. A changed value means a new plan.
- **Never pass `--yes`.** Commands that need CLI confirmation go to the user as `HUMAN` lines.
- **Production:** if preflight prints `WARN production`, continue only after the user types the environment name, then pass `--confirm-production "<name>"`.
- **Credentials** stay in the environment. Never write, print or put a key in app code. In commands you show, name the environment key as `$FLAGSMITH_ENVIRONMENT`, as the scripts do, never by its value.
- **Be brief.** Quote the script lines in a code block and add one or two plain sentences. No tables, no restating.
- If this file disagrees with `flagsmith <command> --help`, trust the help.

## 1. Ask

In one message, ask only for what is missing, and suggest defaults:

- the flag name, the control value and one `key=value` per variant (`control` is a reserved key)
- the exact success event name (case-sensitive) and whether more is better, plus optional guardrail events (`refund`, lower is better)
- for client-side success events: whether the backend can record the same action (for example `purchase_confirmed` from the order service). Add it as a secondary event; it is the ground truth that tells lost events from a real lift
- the environment (default: the one preflight resolves)

## 2. Preflight

`sh <skill-dir>/scripts/preflight.sh` (read only). Fix each `FAIL` with its printed fix. A missing warehouse connection is a write, so it needs a yes first.

## 3. Plan

```sh
sh <skill-dir>/scripts/apply.sh --feature <flag> --control <value> --variant <key>=<value> \
  --event <event> --hypothesis "<why>" [--secondary-event <event>[:down]] [--split 50] --start --dry-run
```

Show the plan and say once that **starting locks the split**, and that completing alone ships nothing. Ask "Apply this plan?" and stop.

Other options: `--type integer|boolean`, `--aggregation count|sum|mean`, `--direction down`, `--metric`, `--name`, `--rollout <pct>`. Leave out `--start` to start later.

## 4. Apply

Run the same command without `--dry-run`. It is idempotent. Report the `RESULT` line.

## 5. Instrument

Read `references/instrument.md`, then propose the smallest diff to the app's existing Flagsmith init:

- `enableEvents: true` (and the events URL for self-hosted)
- `identify(<stable user id>)` before the flag is read
- `getExperimentFlag('<flag>')` or `useExperiment` where the user sees the variant
- `trackEvent('<event>')` with the metric's exact name

Show the diff and wait for a yes. For React Native, mention `@subramanyarao11/flagsmith-experiments-rn` (a community package for events that survive app kills) and add it only on a yes.

## 6. Doctor

`sh <skill-dir>/scripts/doctor.sh <flag> --refresh [--app <dir>]` (read only). It checks the server (status, variant keys, events, exposures, exact event names, sample ratio) and scans the app's code (enableEvents, a stable ID in `identify` or `init({ identity })`, the event names sent, and the in-memory event buffer of React Native and the web SDK). With no flag yet, `doctor.sh --app <dir> --event <event>` scans only the code. It prints only problems, then `SUMMARY`. Relay each `FAIL`/`WARN` with its fix, and get a yes before any change. A refresh is allowed about once per 5 minutes.

## 7. Results and ship

`sh <skill-dir>/scripts/results.sh <flag> --refresh [--truth <metric>]`. Pass `--truth` when a secondary metric records the primary action server side; a `DELIVERY FAIL` means one variant loses more events than another, so its lift is not real. Report the `RECOMMEND` line in plain words, any guardrail whose interval lies wholly on the bad side, and failed doctor checks. A winner needs a 95% chance to beat control, even if the Flagsmith dashboard banner already names one. On `wait`, stop.

To ship, run `sh <skill-dir>/scripts/ship.sh <flag> --winner <key|control> --dry-run`. Say that completing cannot be undone, and wait for a yes. Then run it without `--dry-run`. Pass on the `HUMAN` command (the environment default for everyone outside the experiment), any `WARN` about final results, and the `NEXT` cleanup.

## If something fails

Follow the fix in `ERROR:` lines. For endpoints, the variant-key fix, the lock and known Flagsmith bugs, read `references/api.md`. Never delete an experiment to stop it, because its split keeps serving. Ship it or pause it instead.
