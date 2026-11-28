# flagsmith-experiment

An [Agent Skill](https://agentskills.io) that runs a complete Flagsmith A/B experiment through the [Flagsmith CLI](https://github.com/Flagsmith/flagsmith-cli), from "I want to test X" to a shipped winner. The agent asks before every change. Community project, not made or endorsed by Flagsmith.

- **Steps:** ask, preflight, plan, apply, instrument, doctor, results and ship ([below](#the-seven-steps)).
- **Safety:** nothing is written without an approved plan, `--yes` is never passed, production needs the user to type its name ([below](#safety-rules)).
- **Tokens:** one diagnosis task took 1,588 output tokens with the skill vs 5,054 without ($0.18 vs $0.41). The full six-turn workflow took 6,355 vs 7,914, and only the run with the skill created the experiment ([below](#token-use)).

## Install

Claude Code, as a plugin:

```sh
claude plugin marketplace add Subramanyarao11/flagsmith-experiments-rn
claude plugin install flagsmith-experiment@flagsmith-experiments-rn
```

Any agent that reads Agent Skills, with the [skills CLI](https://github.com/vercel-labs/skills) (name the skill: the repository also holds internal development skills):

```sh
npx skills add Subramanyarao11/flagsmith-experiments-rn --skill flagsmith-experiment
```

Both commands also take the path of a local checkout instead of `Subramanyarao11/flagsmith-experiments-rn`. With `--agent codex claude-code`, the skills CLI installs into `.agents/skills/` (read by Codex) and links it into `.claude/skills/`. Or copy the folder: `cp -R skills/flagsmith-experiment <your-app>/.claude/skills/`.

**Needs:** Flagsmith CLI v2 (`brew install Flagsmith/tap/flagsmith`), `jq`, a POSIX shell, and Flagsmith Cloud or self-hosted 2.263.0+ with Experimentation.

**Credentials** come from the environment: an organisation Master API key in `FLAGSMITH_API_KEY` (Cloud), or in a host-scoped variable for any other host, for example `FLAGSMITH_API_URL=http://localhost:8000` with `FLAGSMITH_API_KEY_localhost_8000`. Pick the environment with `FLAGSMITH_ENVIRONMENT=<client-side key>` and the project with `FLAGSMITH_PROJECT` (or run `flagsmith init`).

Then ask: "A/B test the checkout button copy: 'Add to cart' vs 'Buy now', success is the purchase event."

## The seven steps

| Step | Script | What happens |
| --- | --- | --- |
| 1. Ask | | Asks only for what is missing: flag, variants, the exact event name, environment |
| 2. Preflight | `preflight.sh` | Read-only: CLI, auth, project and environment, server version, warehouse, production warning |
| 3. Plan | `apply.sh --dry-run` | Prints the flag, keyed variants, metric, split and experiment it would create |
| 4. Apply | `apply.sh` | After a yes, creates them (idempotent) and, with `--start`, starts the experiment, which locks the split |
| 5. Instrument | | Proposes the smallest SDK diff (`enableEvents`, `identify`, `getExperimentFlag`, `trackEvent`), applied on a yes |
| 6. Doctor | `doctor.sh` | Read-only: experiment status, variant keys, events, exposures, exact event names, sample ratio, and a scan of the app's code (stable user ID, event names, the in-memory event buffer that a killed app or closed tab loses, in React Native and the web SDK) |
| 7. Results and ship | `results.sh`, `ship.sh` | Per-variant numbers and a recommendation at a 95% threshold, with `--truth` a check that every variant delivers the same share of its events; after a yes, puts the winner on 100%, completes the experiment and makes the results final |

`references/api.md` holds the endpoints and the known Flagsmith issues the scripts work around; `references/instrument.md` holds the SDK changes. `tests/doctor-app.sh` checks the app scan against `example/` and broken fixtures without a server.

To see doctor catch a broken setup, point the CLI at a local Flagsmith (the script refuses any other host and production-looking environments) and run:

```sh
sh skills/flagsmith-experiment/tests/demo-broken.sh          # removes a variant key, writes a demo app sending 'Purchase', deletes the warehouse connection
sh skills/flagsmith-experiment/scripts/doctor.sh demo_checkout --app "${TMPDIR:-/tmp}/flagsmith-demo-app"   # 3 FAIL, one per fault
sh skills/flagsmith-experiment/tests/demo-broken.sh --undo   # repairs all three
```

## Safety rules

- Writes happen only after the user approves a plan printed by the same command with `--dry-run`.
- The skill never passes `--yes`. Commands that ask for CLI confirmation are handed to the user to run.
- Environments whose name looks like production need `--confirm-production "<exact name>"`, which the agent may pass only after the user types the name.
- New flags are created off in every environment. Only the experiment turns them on, for enrolled users.
- Credentials stay in the environment; the scripts never print or store a key.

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

### Works in Codex

The same skill, unchanged, in a second agent. Measured on 27 Nov 2026 with codex-cli 0.166.0 (`codex exec --json`), configured model gpt-6.2-sol at xhigh reasoning, against a local self-hosted Flagsmith 2.290.0. The app was the same one-file broken app as the one-task run above (a random ID per launch, `trackEvent('Purchase')`, no `purchase_confirmed`), and the question was "Is the event_delivery experiment in this app collecting data correctly? …". With the skill in `.agents/skills/`, Codex read `SKILL.md` and ran `preflight.sh`, `doctor.sh --app .` and `results.sh`.

| | With skill | Without |
| --- | ---: | ---: |
| Shell commands | 23 | 47 |
| Input tokens | 496,055 (449,920 cached) | 903,610 (833,152 cached) |
| Output tokens | 6,663 (2,747 reasoning) | 7,103 (2,013 reasoning) |

Both runs found the wrong letter case, the ID that changes on every launch, the missing guardrail event and the missing `eventsApiUrl`. The output saving is small (6%). The gain is 45% less input, about half the shell commands (23 vs 47), and the skill working unchanged in a second agent.
