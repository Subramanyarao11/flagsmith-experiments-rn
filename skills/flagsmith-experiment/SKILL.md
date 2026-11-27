---
name: flagsmith-experiment
description: Runs a complete Flagsmith A/B experiment with the Flagsmith CLI. It checks the setup, plans the flag, keyed variants, metric and split, applies them after approval, instruments the app (identify, getExperimentFlag, trackEvent), diagnoses why results are missing (events, event-name case, exposures per variant, sample ratio), reads results, and ships the winner after approval. Use when the user wants to A/B test, run an experiment, measure a variant or a conversion event with Flagsmith, check why a Flagsmith experiment shows no data, or roll out an experiment's winner. Works with Flagsmith Cloud and self-hosted (2.263.0+).
license: MIT
compatibility: Needs the Flagsmith CLI v2 (brew install Flagsmith/tap/flagsmith), jq and a POSIX shell, plus network access to the Flagsmith API.
metadata:
  cli-version: "2.0.0"
  verified-against: "Flagsmith 2.290.0"
---

# Flagsmith experiment

Takes a user from "I want to test X" to a shipped winner. Seven steps; the user approves every change.

Scripts live in this skill's `scripts/` folder. Run them as `sh <skill-dir>/scripts/<name>.sh` from the user's project. They print one line per step or check (`PASS`/`WARN`/`FAIL`/`PLAN`/`DONE`/`HUMAN`) and end with a summary line, so read their output instead of calling the API yourself.

## Rules

- **No write without an approved plan.** Show the exact plan (from `--dry-run`), wait for a clear yes, then run the same command without `--dry-run`. A new or changed value means a new plan.
- **Never pass `--yes`** to the CLI. When a CLI command needs confirmation, give it to the user to run in their own terminal (`HUMAN` lines).
- **Production:** if preflight prints `WARN production`, say so, and continue only if the user types the environment name. Then pass `--confirm-production "<name>"`. Never assume it.
- **Credentials** come from the environment (`FLAGSMITH_API_URL` and the key variable the CLI names). Never write a key to a file, print it, or put an Admin/Master key in app code.
- Flags are project-wide: a new flag appears in every environment, created off. Only the experiment turns it on, for enrolled users in the chosen environment.
- Keep CLI output small: always `--json --jq '<only the fields you need>'`.
- If something here disagrees with `flagsmith <command> --help`, trust the help; the CLI is new.

## 1. Ask

Collect, in one message, only what is missing from the request:

1. **Flag**: a lowercase name for the flag, for example `checkout_button`.
2. **Variants**: the control value, and one `key=value` per variant (keys are short words; `control` is reserved).
3. **Success event**: the exact event name the app will send (case-sensitive), and whether more is better. Optionally, guardrail events that must not get worse (for example `refund`, lower is better).
4. **Environment**: which one (default: what preflight resolves).

Suggest sensible defaults instead of asking open questions.

## 2. Preflight (read only)

```sh
sh <skill-dir>/scripts/preflight.sh
```

Checks CLI, auth, project and environment, server version, and a warehouse connection that stores SDK events. Fix every `FAIL` with the printed fix before planning. Common ones:

- `FAIL auth … set FLAGSMITH_API_KEY_<host>`: the CLI scopes keys by host for anything but Flagsmith Cloud. Ask the user to export the variable it names with an organisation Master API key.
- No environment selected: ask which one, then `export FLAGSMITH_ENVIRONMENT=<client-side key>` (list them with `flagsmith environment list --jq '.[] | {name, api_key}'`).
- `FAIL warehouse`: creating the connection is a write. Show the printed command and run it only after a yes.

## 3. Plan (read only)

```sh
sh <skill-dir>/scripts/apply.sh --feature <flag> --control <value> \
  --variant <key>=<value> [--variant …] --event <event> \
  --hypothesis "<what should change and why>" [--direction down] [--split 50] --start --dry-run
```

Show the `PLAN`/`EXISTS`/`WARN` lines to the user as they are and add one sentence: **starting locks the split**. Once started, the split can only change through the experiment, and completing it does not ship anything by itself. Ask: "Apply this plan?" Stop and wait.

Options: `--type integer|boolean` for non-string values, `--aggregation count|sum|mean` (default `occurrence`), `--metric <name>`, `--secondary-event <event>[:down]` (guardrail, repeatable; `:down` when lower is better), `--name`, `--rollout <pct of identities>`. Leave out `--start` if the user wants to start later.

## 4. Apply (after approval)

Run the same command without `--dry-run` (plus `--confirm-production "<name>"` if approved). It creates the flag with `flagsmith feature create`, keyed variants with `flagsmith feature variant add --key`, then the metric, the experiment and the start through `flagsmith api`. It is idempotent: rerunning reuses what exists and stops on conflicts. Report the `RESULT` line.

## 5. Instrument (after approval)

Read `references/instrument.md`, find the app's Flagsmith init, and prepare the smallest diff that:

- turns on `enableEvents` (and `eventProcessorConfig.eventsApiUrl` for self-hosted),
- calls `identify(userId)` before the flag is read,
- reads the flag with `getExperimentFlag('<flag>')` (or `useExperiment`) where the user sees it,
- calls `trackEvent('<event>')` where the conversion happens, with exactly the metric's name.

Show the diff and wait for approval before writing. For React Native apps, mention `@subramanyarao11/flagsmith-experiments-rn` for events that survive app kills and offline sessions (community package, not by Flagsmith); add it only on a yes.

## 6. Doctor (read only)

After real or test traffic:

```sh
sh <skill-dir>/scripts/doctor.sh <flag> --refresh
```

One line per check: experiment running, every variant keyed, events arriving, `$flag_exposure` received, each metric's event name received exactly (it flags case mismatches like `Purchase` vs `purchase`), exposures in every variant, sample ratio. Relay each `FAIL` with its fix. A fix that changes code or Flagsmith is a new change: show it and get approval. `--refresh` asks Flagsmith to recompute (about once per 5 minutes); without it the last computed numbers are used.

## 7. Ship (after approval)

```sh
sh <skill-dir>/scripts/results.sh <flag> --refresh
```

Report each `VARIANT` line (n, conversion or mean, lift with interval, chance to beat control), any `GUARDRAIL` whose interval is entirely on the wrong side, and the `RECOMMEND` line in plain words. Results are only as good as the doctor checks; if any failed, say so first. If the recommendation is `wait`, stop here.

When there is a winner and the user wants to ship it:

```sh
sh <skill-dir>/scripts/ship.sh <flag> --winner <key|control> --dry-run
```

Show the plan, say that completing freezes the results and cannot be undone, and wait for a yes. Then run it without `--dry-run`. It puts 100% of enrolled identities on the winner and completes the experiment. Finally, pass on the `HUMAN` command for the environment default (anonymous users and identities outside the experiment). The user runs it, and the CLI asks them to confirm. Mention the `NEXT` cleanup.

## When something fails

- Script `ERROR:` lines say what to do; follow them before retrying.
- For endpoints, payloads, the variant-key fix (`feature variant update --key` fails with HTTP 500) and lock behaviour, read `references/api.md`.
- Do not delete an experiment to stop it: its split keeps serving. Ship or pause it (`flagsmith api api/v1/environments/<env>/experiments/<id>/pause/ -X POST`, after approval).
