# Releases

This project uses [changesets](https://github.com/changesets/changesets) for versioning and publishing. A bot opens and updates a Version Packages PR with the next release's versions and changelogs, and [`.github/workflows/product-sdk-release.yml`](../.github/workflows/product-sdk-release.yml) publishes the commit that merging it creates, only if polkadot-pop-e2e's release gate passed on the PR's last commit.

## TL;DR

1. Add a changeset to `.changeset/` in the PR that makes the change (`pnpm changeset`).
2. Once that PR merges, a bot adds it to the `chore(release): version packages` PR, which shows the versions and changelog entries the next release publishes.
3. The release gate runs on that PR. Merge it after the gate passes; merging it publishes the release.

## When does a PR need a changeset?

**Rule of thumb:** if your PR will change the published artifact for any `@parity/product-sdk-*` package, it needs a changeset. If it touches nothing a consumer will ever install, it doesn't.

CI enforces this: the `product-sdk: Changeset location` check runs `pnpm changeset status` and fails a PR that changes anything under `packages/` or `pnpm-workspace.yaml` without adding a changeset. A PR whose changes don't need release notes, such as test-only changes, adds an empty one with `pnpm changeset --empty`.

### Needs a changeset

- Any change under `packages/*/src/` that's not behind `if (import.meta.vitest)`.
- Any change to a package's `package.json` — bumping a dep version, renaming
  a dep, adding or removing `peerDependencies` / `exports` / `files`.
- Any change to a package's public README.md, since READMEs ship to npm.
- Any catalog entry change in `pnpm-workspace.yaml` that flows through
  `catalog:` references in published packages.
- Any rename, removal, or signature change to an exported symbol — even
  if you're "only" cleaning up. Consumers see it.

Bump type rule:
- **`patch`** — bug fix, no public-API change.
- **`minor`** — new public API surface; or, under pre-1.0 semver,
  any breaking change (since major is still `0`). Most of our packages
  are pre-1.0, so most breaking changes go out as `minor`.
- **`major`** — reserved for post-1.0 breaking changes.

### Doesn't need release notes

These need no changeset, or an empty one (`pnpm changeset --empty`) when the PR changes files under `packages/`:

- Test-only changes (`*.test.ts`, anything in the `if (import.meta.vitest)` block of a source file) and changes under `examples/`.
- CI workflow / GitHub Action changes under `.github/`.
- Docs that don't ship: anything in `local-docs/`, `RELEASES.md` itself, root-level `*.md` files not bundled into a package.
- `skills/` updates (consumed by tooling, not published).
- CHANGELOG-only edits to correct an already-published entry (this fixes
  the historical record without bumping the version).
- Lockfile-only refreshes that don't change any published artifact.

### When in doubt

Run `pnpm changeset status` on your branch before opening the PR. If it
lists no packages and the diff touches `packages/*/src/`, you probably
need one. If it lists packages that *shouldn't* be bumping, your
changeset over-specifies — narrow it.

### The umbrella exception

The "every PR needs one" rule has one wrinkle worth knowing: when a
constituent package gets a minor bump, you must **also** explicitly list
`@parity/product-sdk` (the umbrella) at minor in the same changeset.
Otherwise the umbrella cascades only at patch level and ends up at a
lower version than the child it re-exports. See
[Umbrella policy](#umbrella-parityproduct-sdk-policy) below.

## Authoring a changeset

```bash
# From the product-sdk/ directory:
pnpm changeset
```

You'll be prompted for:

- **Affected packages** — every workspace package that needs a version
  bump in this wave. Don't forget cascades: if package A consumes
  package B via `workspace:*` and B's public API changes, A may need
  to bump too (changesets-cli handles transitive cascades automatically,
  but only at the patch level — see "Umbrella policy" below).
- **Bump type per package**:
  - `patch` — bug fix; no public-API change.
  - `minor` — new public API surface; or, under pre-1.0 semver,
    breaking changes (since major is still `0`). Most of our
    packages are pre-1.0.
  - `major` — reserved for post-1.0 breaking changes.
- **Summary** — one sentence. The body renders into the per-package
  `CHANGELOG.md`, so write it for your future self trying to remember
  what changed.

### Naming

`pnpm changeset` generates files like `funny-rabbits-paint.md`. Rename
to something descriptive in kebab-case before committing — past waves
used names like:

- `paseo-next-v2-swap.md`
- `expose-query-failure-value.md`
- `host-request-resource-allocation.md`
- `terminal-papi-native-signer.md`

Rename it and commit it directly under `.changeset/`. Don't put it in a subdirectory: the CLI reads one as a legacy v1 changeset, which breaks the next release. The `product-sdk: Changeset location` check rejects one.

### Umbrella `@parity/product-sdk` policy

When any constituent package gets a **minor** bump in a release wave,
**list `@parity/product-sdk` (the umbrella) explicitly as a minor in
the changeset alongside the constituent**.

Without this, `@parity/product-sdk` only cascades at patch level
(controlled by `updateInternalDependencies: "patch"` in
`.changeset/config.json`) — and the umbrella ends up at a lower bump
than the child it re-exports. Prior waves (0.3.0 → 0.4.0, 0.4.0 →
0.5.0) have followed this policy; keep it consistent.

Example changeset header:

```md
---
"@parity/product-sdk": minor
"@parity/product-sdk-contracts": minor
---
```

## Previewing what the next release will do

```bash
pnpm changeset status
```

Lists every package that will get bumped, at what level, including transitive-dependency cascades. Run it on your branch to sanity-check the wave; the Version Packages PR shows the same for everything merged so far.

Example output:

```
Packages to be bumped at patch:
  - @parity/product-sdk-terminal
  - @parity/product-sdk-bulletin
  ...

Packages to be bumped at minor:
  - @parity/product-sdk
  - @parity/product-sdk-contracts
```

## Dev cuts of a PR

`product-sdk-dev-publish.yml` publishes a PR's unmerged packages as `<next version>-dev.<pr>.<iteration>` under the `dev` npm tag, so `npm install` never picks them up. It builds the PR merged into `main` with every changeset in `.changeset/` applied. A cut starts when:

- the PR gets a `ci:dev-publish-<iteration>` label, `ci:dev-publish-0` for the first cut. Labels exist for iterations 0 to 4; start a later one from the Actions tab;
- someone runs "product-sdk: Dev publish" from the Actions tab with the PR number and an iteration;
- a PR that closes a `runtime-break` issue (its title starts with `runtime-break`, or it has that label) is opened, reopened or pushed to. These cuts are versioned `<next version>-push.<pr>.<run number>`.

Every cut of a PR that closes a `runtime-break` issue updates one comment on the issue, listing the versions and the `product_sdk` line for the runtime team's gate run.

When a cut publishes a package that polkadot-pop-e2e's chain-tests install, it then runs [polkadot-pop-e2e's release gate](https://github.com/paritytech/polkadot-pop-e2e#the-release-gate) on the packages it built, against the live previewnet and paseo-next-v2 runtimes. The gate reports in the run without failing it.

## Release gate on a PR

`product-sdk-pr-gate.yml` runs [polkadot-pop-e2e's release gate](https://github.com/paritytech/polkadot-pop-e2e#the-release-gate) on a PR's packages without publishing anything, against the live previewnet and paseo-next-v2 runtimes. The gate installs the PR's package tarballs in place of the npm versions.

On the Version Packages PR it runs on every push, on the PR's last commit, and the `product-sdk: Release PR gate` check fails when the gate does. A new push cancels the gate still running on the previous one. The `Main` ruleset requires that check, so the Version Packages PR can't merge, auto-merge included, until the gate passes on its last commit; only an admin or the release bot app, both on the ruleset's bypass list, can. On any other PR the check passes, after the advisory gate when it has the `release-gate` label.

Any other PR gets the gate when it gets the `ci:release-gate` label, or when someone runs "product-sdk: Release gate on a PR" from the Actions tab with the PR number. These runs build the PR merged into `main`, and only report. PRs from forks are not gated.

## How a release goes out

On every push to `main` that changes `product-sdk/`, `product-sdk-version-packages.yml` runs [changesets/action](https://github.com/changesets/action). While `.changeset/` contains changesets, it opens one PR from `changeset-release/main`, titled `chore(release): version packages`, and updates it on each run: `main` with `pnpm version-packages` applied, which runs `pnpm changeset version` and `pnpm format`. That bumps versions in each affected `package.json`, appends entries to each `CHANGELOG.md` and deletes the consumed changesets.

That PR is the release. Merge it once its `product-sdk: Release PR gate` check passed on its last commit. `product-sdk-release.yml` then publishes the merge commit, after it checks that:

- its `product-sdk/` is the same as in the PR's last commit, the one the gate tested;
- `product-sdk: Release PR gate` passed on that commit.

It packs every package, tags each version npm doesn't have yet (`@parity/product-sdk@0.5.0`, etc.) at the merge commit, and hands the tarballs to `paritytech/npm_publish_automation`, which publishes the versions npm doesn't have. The release doesn't commit anything to `main`.

When a check fails, the run fails without publishing anything:

- If the gate hadn't passed when the PR merged, rerun the gate on the PR, then rerun the release run.
- If `product-sdk/` changed on `main` before the bot updated the PR, run "product-sdk: Release" from the Actions tab on `main`. It runs the release gate on `main`'s packages and publishes them once the gate passes.

A rerun after npm_publish_automation failed publishes only the versions npm still doesn't have. Once npm has them, [the GitHub release](#the-github-release) is created.

## The GitHub release

When the release run tags an `@parity/product-sdk` version, the publish job's last step starts `product-sdk-github-release.yml` with that version. It's a separate run, because npm_publish_automation refuses a release run while one of its jobs waits for a runner. It waits for npm to have every version tagged at that commit, then creates the GitHub release `v<version>` on the umbrella tag. Its notes are each package's new `CHANGELOG.md` entries, every changeset once under the first package that lists it with a link to its PR, and a "Versions in this release" table. The umbrella comes last, so it shows only the changes no constituent already lists.

If npm doesn't have the versions after 30 minutes, the run fails without creating the release. Once they're published, run "product-sdk: GitHub release" from the Actions tab with the umbrella version. A version that already has a GitHub release is skipped, so a rerun is harmless. To change the notes, edit the release on GitHub.

## Notes

- **No changeset = no release.** See [When does a PR need a changeset?](#when-does-a-pr-need-a-changeset) above. A PR without a changeset doesn't add anything to the Version Packages PR.
- **Multiple changesets accumulate across PRs.** Each one runs through
  `pnpm changeset version` together at release time. Don't try to
  pre-merge or combine them on disk — the tool handles aggregation.
- **Highest bump type wins per package.** If two changesets both list
  `@parity/product-sdk-foo` (one `patch`, one `minor`), the resulting
  bump is `minor`.
- **Prereleases only go out under the `dev` tag.** `latest` only ever points at a stable version.
- **Examples and `scripts/bench-consumer` aren't versioned.** They aren't published, so `changeset version` leaves them alone and a change to them doesn't need a changeset.
