# Releases

This project uses [changesets](https://github.com/changesets/changesets) for
versioning and publishing. The release workflow at
[`.github/workflows/product-sdk-release.yml`](../.github/workflows/product-sdk-release.yml)
runs on every push to `main` and publishes when a release PR merges, once
the release gate passed on it.

## TL;DR

1. Author your changeset on a feature branch — park it in
   [`pending-changesets/`](./pending-changesets/) and leave it there.
   Your PR never moves it into `.changeset/`; CI rejects that.
2. A separate `chore(release):` PR promotes the changesets that are
   ready into `.changeset/` and cuts the release wave.
3. The release gate runs on that PR and blocks it until it passes.
   Merging it to `main` is what triggers publishing.

## When does a PR need a changeset?

**Rule of thumb:** if your PR will change the published artifact for any
`@parity/product-sdk-*` package, it needs a changeset. If it touches
nothing a consumer will ever install, it doesn't.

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

### Doesn't need a changeset

- Test-only changes (`*.test.ts`, anything under `examples/`, anything in
  the `if (import.meta.vitest)` block of a source file).
- CI workflow / GitHub Action changes under `.github/`.
- Docs that don't ship: anything in `local-docs/`, `pending-changesets/`,
  `RELEASES.md` itself, root-level `*.md` files not bundled into a
  package.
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

## The two-directory pattern

| Directory | Tracked by `@changesets/cli`? | Use for |
|---|---|---|
| `.changeset/` | **Yes** — every `.md` file (other than `README.md` and dotfiles) is consumed on the next release | Changesets ready to publish on the next merge to `main` |
| `pending-changesets/` | No — sibling directory, invisible to the CLI | Changesets parked while the underlying PR is still in review or pending dependency work |

Put differently: anything under `.changeset/` will go out on the next
release. If you authored a changeset on a feature branch but the PR
is still iterating, parking it under `.changeset/` means an unrelated
merge could ship your unfinished work. Stage it in
`pending-changesets/` instead and leave it there. The release PR
promotes it. This is enforced by the `product-sdk: Changeset location`
CI check, which fails any PR that adds a file to `.changeset/` unless
the same PR moves it out of `pending-changesets/`.

See [`pending-changesets/README.md`](./pending-changesets/README.md)
for the details — including why we can't nest a subdirectory under
`.changeset/` (the CLI parses subdirs as legacy v1 changesets).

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

Rename and move to `pending-changesets/` (while in progress) or leave
in `.changeset/` (when ready to release).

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

## Promoting a pending changeset

This happens in a dedicated release PR, titled `chore(release): <version>`,
not in the PR that closes the underlying work. Open that PR from a branch
off `main` and move every changeset that is ready to ship:

```bash
git mv pending-changesets/<name>.md .changeset/<name>.md
```

Keep the filename identical. The CI check matches the file leaving
`pending-changesets/` against the file arriving in `.changeset/` by name,
so renaming it during the move fails the check.

Commit the moves. Before merging, update the branch from `main` and wait for the `product-sdk: Release PR gate` check to pass on that commit, then merge before `main` moves again. The release publishes only the commit the gate tested, so a release PR that is behind `main` when it merges, or whose gate hasn't passed, publishes nothing.

## Previewing what the next release will do

```bash
pnpm changeset status
```

Lists every package that will get bumped, at what level, including
transitive-dependency cascades. Run this before merging anything into
`.changeset/` so you can sanity-check the wave.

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

`product-sdk-dev-publish.yml` publishes a PR's unmerged packages as `<next version>-dev.<pr>.<iteration>` under the `dev` npm tag, so `npm install` never picks them up. It builds the PR merged into `main` with its `pending-changesets/` applied. A cut starts when:

- the PR gets a `dev-publish-<iteration>` label, `dev-publish-0` for the first cut;
- someone runs "product-sdk: Dev publish" from the Actions tab with the PR number and an iteration;
- a commit is pushed to a PR that closes a `runtime-break` issue (its title starts with `runtime-break`, or it has that label). These cuts are versioned `<next version>-push.<pr>.<run number>`, and the issue gets one comment, updated on each cut, listing the versions and the `product_sdk` line for the runtime team's gate run.

When a cut publishes a package that polkadot-pop-e2e's chain-tests install, it then runs [polkadot-pop-e2e's release gate](https://github.com/paritytech/polkadot-pop-e2e#the-release-gate) on the packages it built, against the live previewnet and paseo-next-v2 runtimes. The gate reports in the run without failing it.

## Release gate on a PR

`product-sdk-pr-gate.yml` runs [polkadot-pop-e2e's release gate](https://github.com/paritytech/polkadot-pop-e2e#the-release-gate) on a PR's packages without publishing anything, against the live previewnet and paseo-next-v2 runtimes. The gate installs the PR's package tarballs in place of the npm versions.

On a release PR, any PR whose `.changeset/` holds changesets, it runs on every push. It builds the PR's last commit with `pnpm changeset version` applied, so the packages carry the versions the release publishes, and the `product-sdk: Release PR gate` check fails when the gate does.

Any other PR gets the gate when it gets the `release-gate` label, or when someone runs "product-sdk: Release gate on a PR" from the Actions tab with the PR number. These runs build the PR merged into `main` at the current versions, and only report. PRs from forks are not gated.

## What happens on push to main

The release workflow publishes only the merge of a release PR. Before anything is published it checks that:

- the merge commit has the same content as the release PR's last commit, so the PR was up to date with `main` when it merged;
- no release went out since the merge;
- the `product-sdk: Release PR gate` check passed on the release PR's last commit.

When a check fails, nothing is published and the run fails, and the changesets stay in `.changeset/`. Rerun the gate on the PR and then the release run if the gate was the problem; otherwise release them from a new release PR off `main`. A release PR whose CI run on `main` failed gets its release when that run is rerun.

Then it:

1. Runs `pnpm changeset version` — consumes every `.md` under
   `.changeset/`, bumps versions in each affected `package.json`,
   appends entries to each `CHANGELOG.md`, deletes the consumed
   changeset files.
2. Builds and packs every publishable package.
3. Commits the version bumps as `chore: version packages`.
4. Creates per-package git tags (`@parity/product-sdk@0.5.0`, etc.).
5. Hands off to `paritytech/npm_publish_automation` to publish the packed packages to npm.

Any other push to `main` publishes nothing, including a PR merged while a release runs, which contains that release's changesets.

## Authoring a GitHub release description

The auto-generated changelog text in per-package `CHANGELOG.md` files
is comprehensive but per-package. For the GitHub release on the
umbrella version tag, write a consolidated description that:

- Leads with the headline change(s) for the wave.
- Groups bullet points by package.
- References PR numbers.
- Lists all bumped versions in a "Versions in this release" section.
- Includes a "Migration" section if anything is breaking.

Past release descriptions (linked from each GitHub release) are the
template — match their structure for consistency.

## Notes

- **No changeset = no release.** See [When does a PR need a
  changeset?](#when-does-a-pr-need-a-changeset) above. PRs that don't
  ship a changeset don't fire the release workflow.
- **Multiple changesets accumulate across PRs.** Each one runs through
  `pnpm changeset version` together at release time. Don't try to
  pre-merge or combine them on disk — the tool handles aggregation.
- **Highest bump type wins per package.** If two changesets both list
  `@parity/product-sdk-foo` (one `patch`, one `minor`), the resulting
  bump is `minor`.
- **Prereleases only go out under the `dev` tag.** `latest` only ever points at a stable version.
