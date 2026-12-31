# AGENTS.md

Guidance for agents and people working on this repository.

## Design decisions

Design decisions are recorded as ADRs in [docs/adr/](docs/adr/). The index is [docs/adr/README.md](docs/adr/README.md).
ADRs are written in Japanese. Read the related ADRs before changing a design, and record a new decision as a new ADR.
[docs/architecture.md](docs/architecture.md) is the one-page summary: the invariants, what each part owns, the three
seams between a deployment and the house, and where to add things.

## Design principles

- Keep the implementation and the design simple. Anything specific to one service or one source is a plugin.
- The house is not an outside service but a part of penelope. Parts connect through named seams and the types in
  `packages/contract`; a deployment touches the house only at the three seams of ADR-0108.
- When porting code from natsumi, design the architecture first and port what fits it cleanly. Do not copy natsumi's
  structure as it is.

## Prompts (system prompt, tool descriptions, turn inputs)

- In the shared base, state facts and the environment. Leave the how to the agent.
  When folding is on, tell every model to write details it will need later today in plain turn text.
  Give examples of details to keep, not a checklist. See [ADR-0129](docs/adr/0129-keep-todays-findings-in-turn-text.md).
- The main system prompt explains who she is, where she runs (the sandbox, egress through the Sentinel, the internal
  CA), how events start turns and how turns end, how replies differ from turn text, how background work and schedules
  deliver events, and how sleep, sleepiness, and mood work. Explain what `/memory` carries into a new session and
  that the conversation history does not carry over.
- Keep writing rules, procedures, and per-event handling in the owner's `always.md` or a skill. For the daytime main
  system prompt, only models marked in `models.json` get a shared guidance layer. It can give examples, point out
  common mistakes, and explain how to write and update memory. See
  [ADR-0117](docs/adr/0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md).
- A line that must hold is enforced by the system (the Sentinel, the read-only `.git` of `/memory`), not by a sentence.
- Prompts are written in English. The language she speaks with the owner is left to `personality.md`.
- At session start, only `personality.md`, `always.md`, `handoff.md`, and `PURPOSE.md` are appended from `/memory`.
  Files that exist and fit the per-file limit are appended as written. Japanese memory stays Japanese.

For skills and connector documents, follow [the resident document guide](docs/resident-docs.md).

## Public repository

- This repository is public. Do not write key or token values, inside domain names, IP addresses in the home network
  or the cluster, or private host names.
- Refer to hosts by their role (the model API, GitHub, the VM API, the cluster API server). Use made-up values (such
  as `example.com`) in examples.
- Those values live only in the deployment repository.

## Development

The `Makefile` is the entry point for both languages, and CI only calls its targets. `make help` lists them.

| Part | Language | Where | Image (Dockerfile target) |
| --- | --- | --- | --- |
| Sentinel | Go | `cmd/sentinel/`, `internal/` | `ghcr.io/yuanying/penelope-sentinel` (`sentinel`) |
| backend | TypeScript | `packages/backend` | `ghcr.io/yuanying/penelope-backend` (`backend`) |
| console | TypeScript | `packages/console` | in the backend image |
| runner | TypeScript | `packages/runner` | in the sandbox image |
| sandbox CLIs | TypeScript | `packages/sandbox-tools` | in the sandbox image |
| drawer | TypeScript | `packages/drawer` | in the sandbox image, run by the runner |
| sandbox image | Dockerfile | `Dockerfile` | `ghcr.io/yuanying/penelope-sandbox` (`sandbox`) |
| receivers | TypeScript | `packages/receivers` | `ghcr.io/yuanying/penelope-receivers` (`receivers`) |
| house | TypeScript | `packages/house` | `ghcr.io/yuanying/penelope-house` (`house`) |
| Web UI | TypeScript | `packages/web` | served by the backend |
| house's screen | TypeScript | `packages/house-web` | served by the house |
| shared types | TypeScript | `packages/contract` | — |
| iPhone app | Swift | `apple/` | — (built by Xcode) |

- The Go module is the repository root. go.mod ignores `node_modules/` and `packages/`.
- The TypeScript parts are npm workspaces under `packages/`. Each has `typecheck`, `test` (`node --test`) and
  `build` (`tsc`) scripts where it has code; the root's scripts run them in every workspace.
- Before pushing, run only the local checks relevant to the change. For a changed TypeScript workspace, run
  `npm run typecheck -w <workspace>` and `npm test -w <workspace>`. To run a single test file with `node --test`,
  keep any flags from the workspace's test script. For Go changes, run `go test` on the affected packages and
  `make fmt-check`. Check that `git status --porcelain` is empty.
- CI runs the full suite (`make test`, `lint`, `tidy`, `vuln` and `e2e`, along with formatting, vetting and type
  checks). `make e2e` runs `make images` as a prerequisite. Do not run the full suite locally for every change;
  fix any failures CI reports.
- `make lint` also guards the design. `make boundaries` fails when the backend, the receivers' body or the
  contract's base takes a name of the house (ADR-0108), or when a package imports or declares a package that
  `DEPENDS_ON` in `.github/scripts/check-boundaries.mjs`, the table of dependency directions, does not allow.
  `make adr-ledger` fails when `docs/adr/README.md` and an ADR disagree on its title or Status, or when a
  `Supersedes` lacks its `Superseded by`. `make swift-contract` fails when the iPhone app's `ContractData.swift`
  is not what `packages/contract/scripts/swift-contract.ts` writes from the contract: after changing a limit or an
  error word it takes, run the script and commit the result.

- The iPhone app is outside both: an Xcode project (`apple/Penelope.xcodeproj`) and a Swift package for its core
  (`apple/PenelopeCore`, Foundation only). Its rules are in [apple/CLAUDE.md](apple/CLAUDE.md). For a change under
  `apple/`, run `make apple-test`, and `make apple-build` on a Mac with Xcode; CI runs the core's tests on Linux too.

Keep sandbox CLI launchers in the package that implements the command, under `bin/`. Use `packages/sandbox-tools`
for standalone commands and the service package for commands such as `slackctl` and `avatar`.
The `penelope-memory-eval` and `sdctl` launchers stay in `packages/runner/image/`. `penelope-memory-eval` uses the
runner's configuration, Pi sessions, and night tools. The `sdctl` launcher gives the upstream binary the avatar's
parameter file as the sandbox default.

### The Web UI over a mock backend

`make web-dev` (or `npm run dev -w @penelope/web`) builds the Web UI, serves it at `http://127.0.0.1:5173/` (another
port with `PORT=`) over a mock of the backend's API, and rebuilds and reloads the open pages when a file under `src/` or
`public/` changes. There is no login. The avatar is one of `assets/avatars/` (`AVATAR=natsumi`; penelope by default). The made-up data comes in scenes (`packages/web/dev/scenes.ts`; it prints them on
start): open `/?scene=<name>` to pick one, which the browser keeps in a cookie and which starts over each time it is
picked. What is changed through the UI (a saved memory edit or model setting) lasts until then. The fixtures are typed with
`packages/contract`, so a change to the API fails the type check until they follow it.

### The house's screen over a made-up house

`make house-web-dev` (or `npm run dev -w @penelope/house-web`) builds the house's screen and serves it at
`http://127.0.0.1:5174/` (another port with `PORT=`), rebuilt and reloaded when a file under `src/` or `public/`
changes. The server behind it is the real house (`packages/house`) with made-up rooms and residents
(`packages/house-web/dev/house.ts`): only GitHub and the agents' deployments are stood in for. It prints the addresses
that sign in as each person. A resident addressed with `@` answers.

### Tests

- `make test` is the full test target used in CI. It includes `go test ./...` and the tests of every workspace,
  and needs only the Go and Node toolchains: no cluster, no root, no outside service.
- A test that needs more than that goes behind a make target and, in Go, a build tag of its own, so that `make test`
  never picks it up.
- The iPhone app's targets (`make apple-test`, `make apple-build`) need a Swift toolchain or Xcode, so `make test`
  does not run them either.
- To run `make e2e` in several worktrees on one machine at once, give each its own `COMPOSE_PROJECT_NAME` and
  `VERSION` ([e2e/README.md](e2e/README.md)).

### Versions

- Development tools are versioned by the repository: golangci-lint, govulncheck and kustomize in go.mod's `tool`
  directive, TypeScript in the root's `devDependencies`. Nothing is installed globally.
- The Node of the Dockerfile and of `setup-node` in the workflows are the same version, and so are the Go of the
  Dockerfile and go.mod's `go` directive. Renovate keeps each pair in one group; change them together.

### Releases

- A `vX.Y.Z` tag builds every target of the Dockerfile for linux/amd64 and linux/arm64, pushes it to ghcr.io and makes
  a GitHub Release. A tag is pushed by hand.
- Every Monday, the next patch version is released on its own when every commit since the latest tag is a bot's
  (Renovate's or the vulnerability responder's; `.github/scripts/plan-release.sh` decides and says why). The same
  release is made at once when a pull request from a `vuln-responder/` branch is merged. Both wait until the
  [pinned sandbox base](docs/sandbox-base.md) includes the release commit's base inputs on both platforms.
- A push to main pushes every image under the tag `main`, for the vulnerability tracker to scan, and deletes the
  versions it leaves untagged.

### Compatibility across versions

- A branch, check or rewrite kept for a counterpart of another version (the house and a deployment, the runner and
  the backend, a screen or the app and the house, an older shape on disk) carries a comment where it is:
  `compat(until: v0.35.0): <what it is for>`, with the next minor after the release it goes into ([ADR-0109](docs/adr/0109-mark-compat-branches-with-the-version-to-remove-them.md)).
- For the app and records on disk, also write what tells that the counterpart is new. `make lint` fails once the
  latest tag reaches the version: remove the branch, or write why it stays and raise the version.
