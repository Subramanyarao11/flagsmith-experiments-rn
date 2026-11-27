# flagsmith-experiment

An [Agent Skill](https://agentskills.io) that takes a coding agent through a complete Flagsmith A/B experiment with the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli): preflight, plan, apply, instrument the app, diagnose, read results and ship the winner. The user approves every change. Community project, not made or endorsed by Flagsmith.

## Install

Copy this folder into your agent's skills directory, for example for Claude Code:

```sh
cp -R skills/flagsmith-experiment ~/.claude/skills/            # all projects
cp -R skills/flagsmith-experiment <your-app>/.claude/skills/   # one project
```

Requirements: Flagsmith CLI v2 (`brew install Flagsmith/tap/flagsmith`), `jq`, a POSIX shell, and Flagsmith Cloud or self-hosted 2.263.0+ with Experimentation.

Credentials come from the environment. For Flagsmith Cloud set `FLAGSMITH_API_KEY`. For any other host, the CLI wants a host-scoped variable, for example `FLAGSMITH_API_URL=http://localhost:8000` with `FLAGSMITH_API_KEY_localhost_8000`, holding an organisation Master API key. Select the environment with `FLAGSMITH_ENVIRONMENT=<client-side key>` (and the project with `FLAGSMITH_PROJECT`, or run `flagsmith init`).

Then ask the agent something like: "A/B test the checkout button copy: 'Add to cart' vs 'Buy now', success is the purchase event."

## What is in it

| File | Does |
| --- | --- |
| `SKILL.md` | The seven-step workflow and its safety rules |
| `scripts/preflight.sh` | Read-only: CLI, auth, project and environment, version, warehouse, production warning |
| `scripts/apply.sh` | `--dry-run` prints the plan; without it creates the flag, keyed variants, metric and experiment, idempotently |
| `scripts/doctor.sh` | Read-only: status, variant keys, events, exposures, exact event names, sample ratio |
| `scripts/results.sh` | Read-only: per-variant numbers and a recommendation |
| `scripts/ship.sh` | Puts the winner on 100%, completes the experiment, prints the default-flag command for the human |
| `references/api.md` | Endpoints, payloads and Flagsmith behaviour the scripts rely on |
| `references/instrument.md` | SDK changes for the app |

## Safety

- Writes happen only after the user approves a plan printed by the same command with `--dry-run`.
- The skill never passes `--yes`. Commands that ask for CLI confirmation are handed to the user to run.
- Environments whose name looks like production need `--confirm-production "<exact name>"`, which the agent may pass only after the user types the name.
- New flags are created off in every environment. Only the experiment turns them on, for enrolled users.

## Token use

A full run in Claude Code (Opus 5.5, Nov 27 2026) took six user turns: request, approve plan, approve code diff, check data, results with ship plan, approve ship. It used 7,793 output tokens and 40,459 new context tokens (cache writes), plus 619,623 cache-read tokens across 25 model calls, about $0.60. Most cache reads are the agent's own system prompt being re-read on each call. The skill itself adds about 2,000 tokens when loaded.
