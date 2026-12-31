# Guidance for Claude Code

Working notes for anyone driving this repo through Claude Code. Skim, don't memorize — every rule here links out to the deeper doc.

## Repo layout

This is a meta-repo with two top-level directories:

- `product-sdk/` — the workspace where all packages live. Cd into here before running any `pnpm` command.
- `docs/` — the documentation site, deployed separately.

Inside `product-sdk/`:

- `product-sdk/packages/*` — published `@parity/product-sdk-*` packages. Edit here for any consumer-visible change.
- `product-sdk/examples/*` — demo apps + Playwright e2e specs. Not published.
- `product-sdk/skills/*` — product-API knowledge, consumed by Claude Code via the `Skill` tool. Add a skill when there's reusable "how to use this part of the SDK" content.
- `product-sdk/.changeset/` — changesets for the next release. Every PR that changes a published package adds its own here.
- `product-sdk/RELEASES.md` — the canonical release / changeset doc. Read this before authoring a changeset.

## Build / test / lint

Run from `product-sdk/`:

```bash
pnpm install                                  # workspace install
pnpm -r build                                 # build every package
pnpm -r test                                  # run every package's unit tests
pnpm check                                    # biome lint + format check (this is what CI runs)
pnpm format                                   # auto-fix format issues
pnpm test:e2e                                 # all e2e demos under examples/*

pnpm --filter "@parity/product-sdk-host" build
pnpm --filter "@parity/product-sdk-signer" test
```

For e2e on a single demo: `pnpm --filter "@parity/product-sdk-tx-demo" test:e2e`.

## Changesets

Every PR that changes a published artifact needs a changeset. See [`product-sdk/RELEASES.md#when-does-a-pr-need-a-changeset`](./product-sdk/RELEASES.md#when-does-a-pr-need-a-changeset) for the exact criteria. Important quirks:

- Add your changeset directly under `.changeset/`. Merging your PR doesn't publish anything: a bot adds it to the `chore(release): version packages` PR, and merging that PR publishes the release only if its release gate passed on the PR's last commit.
- CI fails a PR that changes anything under `packages/` or `pnpm-workspace.yaml` without adding a changeset, and one in a subdirectory of `.changeset/` or in the old `pending-changesets/`, all in the `product-sdk: Changeset location` check. When the change doesn't need release notes, add an empty changeset with `pnpm changeset --empty`.
- When any constituent gets a `minor` bump, **also list `@parity/product-sdk` as `minor`** in the same changeset. Otherwise the umbrella cascades only at patch level.

## PR workflow

- **Catching a branch up to `main`**: prefer `git pull origin main` over `git rebase main`. Rebase forces a force-push that desyncs anyone else who has the branch checked out, which is a real coordination cost on a shared repo.
- **CI is authoritative.** Some tests fail on darwin due to ESM-resolution quirks in transitive deps that don't reproduce on Linux. If CI is green and a local test fails, treat it as an environmental issue, not a blocker.
- **Run `pnpm check` before pushing.** Only run `pnpm format` if `pnpm check` actually flags something — don't preemptively reformat after an unrelated change.
- **Labels are code.** Never create, rename or delete one with `gh label` or the web UI: edit [`.github/labels.yml`](./.github/labels.yml), and merging the PR applies it. When filing an issue, set its type (Bug, Feature, Task) and add an `area:` label. [`.github/labels.md`](./.github/labels.md) says what each label means. A new package also needs a line in [`.github/areas.yml`](./.github/areas.yml).
- **Don't commit without being asked** — same default as Claude Code's general rule.

## Codebase gotchas

- **`product-sdk/packages/host/src/truapi.ts` is not `@parity/truapi`.** Despite the name, this file is the host package's accessor + convenience wrappers around the in-house `@parity/truapi` client (built and cached by `transport.ts`); `getTruApi()` returns its `TrUApiClient` and the exported `TruApi` type aliases that. Other `@parity/product-sdk-*` packages consume the ergonomic facades from here rather than importing `@parity/truapi` directly.
- **`product-sdk/packages/descriptors/chains/*/generated/`** is gitignored. Don't try to read or edit it — it's emitted by `pnpm generate` and packed at publish time. Source of truth is the per-chain `.papi/polkadot-api.json`.
- **CHANGELOG files are historical.** A mass rename (e.g. of a dep) should not sweep them — the names that were current at release time should stay frozen.
- **e2e specs may carry `TODO(truapi-migration)` skips.** These are real and load-bearing — track them via the open issue rather than randomly unskipping.
- **The umbrella `@parity/product-sdk` package re-exports many smaller packages.** A bundle-size measurement on the umbrella reflects the transitive graph of everything it touches, not its own code.

## Where to look first for X

| You're looking for | Start here |
|---|---|
| Sign a transaction / signer lifecycle | `product-sdk/packages/signer/src/signer-manager.ts`, `product-sdk/packages/signer/src/providers/host.ts` |
| Host API surface | `product-sdk/packages/host/src/truapi.ts`, `product-sdk/packages/host/src/container.ts` |
| Permission / resource-allocation ergonomics | `product-sdk/packages/host/src/permissions.ts` |
| PAPI chain bindings | `product-sdk/packages/descriptors/chains/<chain>/.papi/polkadot-api.json` |
| Contracts wrapper / dry-runs | `product-sdk/packages/contracts/src/wrap.ts` |
| Cloud storage chain client | `product-sdk/packages/cloud-storage/src/` |
| Write a Pocket card face | `product-sdk/packages/react-renderer/src/components.tsx` |
| Check a face against the protocol | `product-sdk/packages/renderer/src/validate.ts`, `product-sdk/packages/renderer/src/schema.ts` |
| Read Scarcity NFTs and the claims a player holds | `product-sdk/packages/nfts/src/claims.ts`, `product-sdk/packages/nfts/src/collections.ts` |
| Draw a Pocket card from a worker | `product-sdk/packages/host/src/pocket.ts`, `product-sdk/examples/pocket-card-example/` |
| Read or publish a person's avatar | `product-sdk/packages/sdk/src/profile/lookup.ts`, `product-sdk/packages/sdk/src/profile/write.ts`, `product-sdk/examples/profile-example/` |
| Release pipeline | `.github/workflows/product-sdk-version-packages.yml`, `.github/workflows/product-sdk-release.yml`, `product-sdk/RELEASES.md#how-a-release-goes-out` |
| GitHub release notes | `.github/workflows/product-sdk-github-release.yml`, `.github/scripts/product-sdk-release-notes.mjs`, `product-sdk/RELEASES.md#the-github-release` |
| Dev cuts and the release gate | `.github/workflows/product-sdk-dev-publish.yml`, `.github/workflows/product-sdk-prerelease.yml`, `.github/workflows/product-sdk-pr-gate.yml`, `.github/workflows/product-sdk-release-gate.yml`, `product-sdk/RELEASES.md#dev-cuts-of-a-pr`, `product-sdk/RELEASES.md#release-gate-on-a-pr` |
| Labels on issues and PRs | `.github/labels.md`, `.github/labels.yml`, `.github/areas.yml`, `.github/workflows/sync-labels.yml`, `.github/workflows/pr-triage.yml`, `.github/workflows/issue-areas.yml`, and the scripts they run in `.github/scripts/` |
| Descriptor drift refresh PRs | `.github/workflows/product-sdk-descriptors-drift.yml`, `.github/scripts/descriptors-probe.sh`, `.github/scripts/descriptors-refresh.sh`, `.github/scripts/descriptors-open-pr.sh`, `product-sdk/packages/descriptors/README.md` |

## Don't touch without good reason

- Published CHANGELOGs (historical record).
- `product-sdk/packages/descriptors/chains/*/generated/` (regenerated by tooling).
- The `RELEASES.md` umbrella-bump policy (prior release waves are locked into this convention).
- `.github/workflows/product-sdk-release.yml` (release pipeline — coordinate before changing).

## Skills

When the user's question matches a skill, invoke it via the `Skill` tool rather than reimplementing the answer from source. Active skills:

- `product-sdk-app-builder` — scaffolding a new product app.
- `product-sdk-chain-connection` — connecting to a chain.
- `product-sdk-transactions` — signing + submitting txs.
- `product-sdk-contracts` — contract calls (queries, txs).
- `product-sdk-cloud-storage` — cloud-storage chain client.
- `product-sdk-statement-store` — statement store.
- `product-sdk-nfts` — Scarcity collection and item-catalogue reads, the claims a player holds with the proof a mint spends, what a claim reveals through `previewClaim`, verified artwork, the descriptor entries they need, and the open metadata schema.
- `product-sdk-individuality` — personhood / membership state reads, the account to username read, the game and its prize draws, the account and lite sign-up paths, the two-transaction lite bind flow, full-personhood registration, ring-VRF proof contexts and ring locations, and the person, lite-alias and score-participant origin extensions.
- `product-sdk-pocket-cards` — Pocket cards: writing a face in JSX, checking it, and drawing it from a worker.
- `product-sdk-funding-provider` — funding providers: answering the core's quote, assign and cancel calls, saving before every external step, crediting, collecting, refunding, progress, screens, and testing resume after a crash.
- `product-sdk-profile` — the avatar a person publishes under their dotNS name: the three answers a read gives, loading it through the host's preimage lookup, and the read-rewrite-prepare-submit-verify recipe to set or clear it, where the product signs, maps and submits.
- `product-sdk-utilities` — address, crypto, logger, local-storage, utils.
- `migrating-to-product-sdk` — porting from legacy stacks.
