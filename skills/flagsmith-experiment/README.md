# flagsmith-experiment

An [Agent Skill](https://agentskills.io) that takes a coding agent through a complete Flagsmith A/B experiment with the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli): preflight, plan, apply, instrument the app, diagnose, read results and ship the winner. The user approves every change. Community project, not made or endorsed by Flagsmith.

## Install

Claude Code, as a plugin:

```sh
claude plugin marketplace add Subramanyarao11/flagsmith-experiments-rn
claude plugin install flagsmith-experiment@flagsmith-experiments-rn
```

Any agent that reads Agent Skills ([skills CLI](https://github.com/vercel-labs/skills); the repository also holds internal development skills, so name this one):

```sh
npx skills add Subramanyarao11/flagsmith-experiments-rn --skill flagsmith-experiment
```

Or copy the folder into your agent's skills directory, for example `cp -R skills/flagsmith-experiment <your-app>/.claude/skills/`.

Requirements: Flagsmith CLI v2 (`brew install Flagsmith/tap/flagsmith`), `jq`, a POSIX shell, and Flagsmith Cloud or self-hosted 2.263.0+ with Experimentation.

Credentials come from the environment. For Flagsmith Cloud set `FLAGSMITH_API_KEY`. For any other host, the CLI wants a host-scoped variable, for example `FLAGSMITH_API_URL=http://localhost:8000` with `FLAGSMITH_API_KEY_localhost_8000`, holding an organisation Master API key. Select the environment with `FLAGSMITH_ENVIRONMENT=<client-side key>` (and the project with `FLAGSMITH_PROJECT`, or run `flagsmith init`).

Then ask the agent something like: "A/B test the checkout button copy: 'Add to cart' vs 'Buy now', success is the purchase event."

## What is in it

| File | Does |
| --- | --- |
| `SKILL.md` | The seven-step workflow and its safety rules |
| `scripts/preflight.sh` | Read-only: CLI, auth, project and environment, version, warehouse, production warning |
| `scripts/apply.sh` | `--dry-run` prints the plan; without it creates the flag, keyed variants, metric and experiment, idempotently |
| `scripts/doctor.sh` | Read-only: status, variant keys, events, exposures, exact event names, sample ratio, plus a scan of the app's code: `enableEvents`, `identify()` or `init({ identity })` with a stable ID, the event names sent (literals and simple constants) against the metric, and React Native's in-memory event buffer. Without a flag (`--app <dir> --event <name>`) it scans only the code |
| `scripts/results.sh` | Read-only: per-variant numbers, its own sample-ratio check and a recommendation at a 95% threshold |
| `scripts/ship.sh` | Puts the winner on 100%, completes the experiment, makes its results final, prints the default-flag command for the human |
| `tests/doctor-app.sh` | Runs the app scan against `example/` (expects 0 fail, 0 warn) and against fixtures with each pitfall; needs no server |
| `references/api.md` | Endpoints, payloads, Flagsmith behaviour the scripts rely on, and known Flagsmith issues they work around |
| `references/instrument.md` | SDK changes for the app |

## Safety

- Writes happen only after the user approves a plan printed by the same command with `--dry-run`.
- The skill never passes `--yes`. Commands that ask for CLI confirmation are handed to the user to run.
- Environments whose name looks like production need `--confirm-production "<exact name>"`, which the agent may pass only after the user types the name.
- New flags are created off in every environment. Only the experiment turns them on, for enrolled users.

## Token use

Measured on 27 Nov 2026 with Claude Code 2.1.332 (`claude -p`, Opus 5.5), against a local self-hosted Flagsmith 2.290.0, in a small Expo app. Each run started in a fresh session with the same prompts. Cost is what Claude Code reported.

**Full workflow, six user turns** (request, "apply the plan", "apply the diff", "is it collecting data?", "results, ship if clear", "ship it"):

| | With skill | Without skill |
| --- | --- | --- |
| Outcome | Experiment created, app instrumented, checked, winner shipped, experiment completed; stopped for approval before every write | Edited app code without asking; never found the Flagsmith CLI, so nothing was created in Flagsmith |
| Model calls | 22 | 20 |
| Output tokens | 6,355 | 7,914 |
| Input / cache write / cache read | 34 / 38,669 / 572,855 | 32 / 32,859 / 446,376 |
| Cost | $0.55 | $0.51 |

**One task: "Is this experiment collecting data correctly?"**, on an app with a random ID per launch and `trackEvent("Purchase")` against a `purchase` metric, read-only tools, one turn. The prompt said that the CLI is installed and authenticated:

| | With skill | Without skill |
| --- | --- | --- |
| Found | Both bugs, the guardrail event never sent, the in-memory event buffer | Both bugs and a placeholder environment key; not the missing guardrail event |
| Model calls | 7 | 16 |
| Output tokens | 1,588 | 5,054 |
| Input / cache write / cache read | 12 / 15,703 / 111,954 | 32 / 27,132 / 475,024 |
| Cost | $0.18 | $0.41 |

The skill adds about 185 tokens to every session (its description) and about 1,000 when it loads (`claude plugin details`).
