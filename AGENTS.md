# Project instructions

Community toolkit for running reliable Flagsmith experiments in React Native apps. Not affiliated with Flagsmith.

## What lives here

| Path | What it is |
| --- | --- |
| `src/` | The npm package `@subramanyarao11/flagsmith-experiments-rn`: a durable event queue that wraps the official `@flagsmith/react-native` SDK so experiment events survive app kills, backgrounding and offline sessions |
| `example/` | Expo example app that runs a real experiment against self-hosted Flagsmith |
| `skills/flagsmith-experiment/` | An Agent Skill (agentskills.io format) that sets up, checks and ships a Flagsmith experiment with the Flagsmith CLI |
| `selfhost/` | Docker Compose for self-hosted Flagsmith and a seed script |

## Commands

Use the committed Yarn (4.18.1, via `packageManager`) and Node 24 (`.nvmrc`). Do not use npm or pnpm to install.

```sh
yarn                 # install
yarn typecheck       # TypeScript
yarn lint            # ESLint + Prettier
yarn test            # unit tests
yarn prepare         # build the package with react-native-builder-bob
yarn example start   # run the Expo example
```

Run `yarn typecheck && yarn lint && yarn test && yarn prepare` before every commit that touches `src/` or `example/`.

## Skills

Project-local skills live in `.agents/skills/`. Read the relevant one before the work it covers:

- `create-react-native-library`: package setup, Bob builds, the example workspace
- `react-native-best-practices`: `AppState` and lifecycle handling, listener cleanup, performance
- `react-native-testing`: React hooks and component tests (check the installed testing-library version first)
- `github-actions`: CI workflows

For Expo APIs, read the docs for the installed Expo SDK version rather than relying on memory.

## Git workflow

- `main` is always green. Work on a branch per task: `feat/…`, `fix/…`, `docs/…`, `chore/…`, `ci/…`, `test/…`.
- Conventional Commits: `type(scope): summary`, imperative, under 72 characters. Scopes: `queue`, `react`, `example`, `skill`, `selfhost`, `ci`, `docs`.
- Small commits that each build and pass checks. Merge to `main` through a pull request.
- Never rewrite history on `main` or on a branch someone else is working on.
- Stay inside the paths your task owns. If you need to change shared files (`package.json`, `yarn.lock`, CI), say so in the pull request.

## Boundaries

- Never commit secrets, tokens, environment keys, `.env` files, build output or `node_modules`. Configuration comes from environment variables; commit only `.env.example` files with empty values.
- Do not add planning, status or scratch documents to the repository. Keep notes outside version control.
- Do not publish to npm, create tags or releases, change repository settings or post on the maintainer's behalf.
- Do not claim Flagsmith endorsement or use Flagsmith branding beyond naming compatibility.
- Report results honestly. A passing unit test is not evidence that a device or server behaves a certain way; say what was actually run.

## Facts worth knowing

- The official SDK sends experiment events through the `fetch` passed to `flagsmith.init`, to `<eventsApiUrl>v1/events` with an `X-Environment-Key` header. Since 12.5.0 it retries failed batches in memory, but it never persists them.
- Experiments need identified users, a connected warehouse and a key on every variant. Event names are case-sensitive and must match the metric exactly; unmatched events are dropped silently.
- Self-hosted Flagsmith stores events only when the environment's warehouse connection is `{"warehouse_type": "postgres", "config": {"source": "flagsmith_database"}}`.
