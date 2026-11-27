# Flagsmith experiment API reference

Load this only when a script fails or you need a call the scripts do not make. Verified against Flagsmith 2.290.0 and Flagsmith CLI v2.0.0.

Every call goes through `flagsmith api <path>`, which uses the CLI's credentials. `<env>` is the client-side environment key. Keep output small with `--jq`. `-F` does not build nested objects, so send JSON bodies with `--input -`:

```sh
jq -nc '{...}' | flagsmith api api/v1/environments/<env>/experiments/ -X POST --input - --jq '{id,status}'
```

## Credentials

- `FLAGSMITH_API_URL` selects the instance. For any host other than `api.flagsmith.com`, the CLI ignores `FLAGSMITH_API_KEY` and reads a host-scoped variable: `http://localhost:8000` → `FLAGSMITH_API_KEY_localhost_8000`, `https://flags.example.com` → `FLAGSMITH_API_KEY_flags_example_com`, `https://my-flags.example.com` → `FLAGSMITH_API_KEY_my__flags_example_com` (a hyphen becomes a double underscore). The error message names it; trust it over this rule.
- The key must be an organisation Master API key (or `flagsmith login`). A dashboard user token is rejected as a "legacy user authtoken".
- `flagsmith auth status --jq .kind` shows which credential is in use.

## Endpoints

All experiment endpoints are environment-scoped: `api/v1/environments/<env>/…`.

| Purpose | Call |
| --- | --- |
| Server version | `GET version/` → `image_tag`, `experimentation_enabled`, `is_saas` |
| Warehouse connections | `GET warehouse-connections/` → `warehouse_type`, `status`, `config.source`, `total_events_received`, `last_event_received_at` |
| Event names received | `GET warehouse-connections/<id>/events/` → `{events: [...], is_truncated}` |
| Create warehouse (self-hosted) | `POST warehouse-connections/` `{"warehouse_type":"postgres","name":"Flagsmith database","config":{"source":"flagsmith_database"}}` |
| Metrics | `GET/POST experiment-metrics/`, `GET/PUT/PATCH/DELETE experiment-metrics/<id>/` |
| Experiments | `GET/POST experiments/` (`?status=`), `GET/PATCH/DELETE experiments/<id>/` |
| Start, pause, complete | `POST experiments/<id>/start/`, `…/pause/`, `…/complete/` (no body) |
| Change the split | `PATCH experiments/<id>/rollout/` (full rollout object, see below) |
| Exposures | `POST experiments/<id>/exposures/refresh/`, then `GET experiments/<id>/exposures/` |
| Results | `POST experiments/<id>/results/refresh/`, then `GET experiments/<id>/results/` |
| OpenAPI schema | `GET api/v1/swagger.json` |

Warehouse types: `flagsmith` (Cloud only; on self-hosted the events endpoint then answers 404), `postgres`, `snowflake`, `clickhouse`, `databricks`. Self-hosted Flagsmith stores SDK events itself only with `postgres` + `config.source: flagsmith_database`. Without a connected warehouse the SDK's events are rejected.

### Metric

```json
{"name": "purchase", "aggregation": "occurrence", "direction": "up",
 "definition": {"version": 1, "event": "purchase"}}
```

`aggregation`: `occurrence` (did the user do it), `count`, `sum`, `mean` (of the event `value`). `direction`: `up`, `down`, `informational`. The event name is case-sensitive and must equal what the app sends; unmatched events are dropped without an error.

### Experiment

```json
{"feature": 12, "name": "Checkout copy", "hypothesis": "…",
 "metrics": [{"metric": "3", "expected_direction": "increase"}],
 "experiment_rollout": {"enabled": true, "rollout_percentage": 100,
   "feature_state_value": {"type": "string", "value": "<control value>"},
   "multivariate_feature_state_values": [
     {"multivariate_feature_option": 34, "percentage_allocation": 50}]}}
```

- `expected_direction`: `increase`, `decrease`, `not_increase`, `not_decrease`.
- Control gets `100 - sum(percentage_allocation)` and is always called `control`.
- One active experiment per feature. `status`: `created`, `running`, `paused`, `completed`.

### Results payload

`results.payload.metrics[]`: `metric_id`, `variants.<key>.{n, sum, sum_squares}`, `inference.<key>.{chance_to_win, lift, ci_low, ci_high}` (each non-control variant against control), plus `results.payload.srm_p_value` (often `null`, see below), `results.is_final`. `exposures.payload.timeseries.points[].new_identities.<key>` gives exposures per variant. Both are `null` until a refresh has run; refresh is rate-limited to about once per 5 minutes.

## Variant key

Every variant needs a key. Identities in a keyless variant get `variant: null`, and on 2.290.0 the experiment then counts no exposures for any arm, control included. Exposures sent while a key was missing were still uncounted after the key was added, so fix this before traffic arrives. `control` is reserved. Add variants with `flagsmith feature variant add <feature> --value V --key K --weight 0`. `flagsmith feature variant update … --key` fails with HTTP 500 (it sends PATCH), so add a key to an existing variant with a full PUT, which works even while the experiment runs:

```sh
P=<project id>; F=<feature id>; O=<option id>
flagsmith api api/v1/projects/$P/features/$F/mv-options/$O/ --jq '.key = "green"' |
  flagsmith api api/v1/projects/$P/features/$F/mv-options/$O/ -X PUT --input - --jq '{id,key}'
```

## Lock

Creating an experiment adds a system segment (`experiment-<id>-rollout`) with an override that serves the split. While the experiment exists:

- The override cannot be edited or deleted with `flagsmith flag update/delete --segment` (HTTP 409 `system_segment_modification`). Change it only with `PATCH experiments/<id>/rollout/`.
- The override keeps serving after the experiment is completed, and even after the experiment is deleted ([Flagsmith#9120](https://github.com/Flagsmith/flagsmith/issues/9120)). Completing does not ship anything by itself. To ship, set the rollout to 100% on the winner first, then complete (`scripts/ship.sh` does this).
- A completed experiment's rollout cannot be changed ("Cannot change the rollout of a completed experiment"). If an experiment was completed before shipping, start a new experiment on the flag with the winner at 100%, or ask Flagsmith support.
- The environment default (`flagsmith flag update`) stays editable, but enrolled identities do not see it.

## Scope

Flags and their variants belong to the project, so a new flag appears in every environment. `scripts/apply.sh` creates it off (`feature create` without `--enabled`); the experiment's override turns it on for enrolled identities only, and other environments keep serving it off with the control value. Metrics, warehouse connections and experiments belong to one environment.

## Confirmations

`flagsmith flag update`, `flag delete` and other destructive commands ask for confirmation, and fail without a terminal unless `--yes` is passed. Never pass `--yes`. Print the command for the user to run in their own terminal, where the CLI asks them to confirm. `flagsmith api`, `feature create` and `feature variant add` do not prompt, so run them only after the user approved the plan.

## Known Flagsmith issues

Open upstream as of 27 Nov 2026, all seen on 2.290.0. The scripts work around each one; recheck when upgrading.

| Issue | What happens | What the scripts do |
| --- | --- | --- |
| [#9120](https://github.com/Flagsmith/flagsmith/issues/9120) | Completing an experiment leaves its rollout override in place, so a later change to the flag never reaches enrolled identities. | `ship.sh` sets the rollout to 100% on the winner before completing. |
| [#9128](https://github.com/Flagsmith/flagsmith/issues/9128) | `srm_p_value` is `null` while the environment-default weights are 0 (which creating an experiment sets) and on every final result. | `doctor.sh` and `results.sh` run a chi-square test against the configured split (p < 0.001) and never read `null` as a pass. |
| [#9129](https://github.com/Flagsmith/flagsmith/issues/9129) | Completing does not compute final results: `is_final` stays `false` until one more refresh, which the 5-minute limit may refuse (429, "available in N seconds"). After that, refresh answers 400 "Results are final". | `ship.sh` requests the refresh and says when to retry; `results.sh` marks non-final results of a completed experiment. |
| [#9133](https://github.com/Flagsmith/flagsmith/issues/9133) | The dashboard banner names a winner at any chance to win (for example 64%), while the docs use 95% / 5%. | `results.sh` keeps the 95% threshold and says the banner may disagree. |
| [#9136](https://github.com/Flagsmith/flagsmith/issues/9136) | `PUT experiments/<id>/` always fails (400 on `feature`), so the MCP server's `update_experiment` tool cannot rename an experiment or change its hypothesis. | Use `PATCH experiments/<id>/` with only the changed fields, for example `{"hypothesis": "…"}`. |
