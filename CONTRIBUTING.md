# Contributing

Thanks for helping improve this project. Please read the [Code of Conduct](./CODE_OF_CONDUCT.md) before participating.

## Project overview

This repository contains a JavaScript-only React Native library and an Expo example app. The library wraps the official `@flagsmith/react-native` SDK with a durable queue for experiment events. There is no native Android or iOS code in this package.

## Development setup

Use Node 24 as specified in [`.nvmrc`](./.nvmrc) and the committed Yarn 4.18.1 launcher. Install dependencies from the repository root with:

```sh
yarn
```

Do not use npm or pnpm to install repository dependencies. The root workspace includes the library and `example/` app.

Run the checks used by CI:

```sh
yarn typecheck
yarn lint
yarn test
yarn prepare
```

`yarn prepare` builds the distributable package with React Native Builder Bob. To build the example for web, run:

```sh
yarn example build:web
```

## Running the example

The example uses the workspace version of the library. Start Expo from the repository root with:

```sh
yarn example start
```

Use `yarn example web` to open the web target. Android and iOS commands are available through `yarn example android` and `yarn example ios` when the corresponding local simulator or device tooling is installed.

For a local Flagsmith server, follow [`selfhost/README.md`](./selfhost/README.md): copy its empty environment template, start Docker Compose, configure a warehouse connection, and use the resulting environment key in the example. Never commit local credentials or `.env` files.

## Branches and commits

Create a focused branch from `main` using a type prefix such as `feat/`, `fix/`, `docs/`, `test/`, `ci/`, or `chore/`. Keep commits small and use Conventional Commits, for example:

```text
fix(queue): persist events while offline
docs: clarify self-hosted setup
```

Keep the commit subject imperative and under 72 characters. The allowed scopes are `queue`, `react`, `example`, `skill`, `selfhost`, `ci`, and `docs`.

## Pull requests

Before opening a pull request, run the checks relevant to your changes and review the resulting diff. Pull requests should explain the user-visible effect, include exact verification commands, and call out anything that could not be tested. Use the repository pull request template and keep changes limited to one cohesive goal.
