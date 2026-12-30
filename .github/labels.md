# Labels

Every label is defined in [`labels.yml`](./labels.yml). Names are `family:value`, and the family says which question the label answers.

| Family | Answers | Goes on |
| --- | --- | --- |
| `area:` | Which part of the SDK is it about? | Issues |
| `needs:` | What is blocking it? | Issues and PRs |
| `status:` | Who acts next? | PRs |
| `size:` | How much is there to review? | PRs |
| `ci:` | Which extra runs does this PR get? | PRs |

An issue's type (Bug, Feature, Task) is an issue field, not a label. A PR's type and scope are in its title, and a `!` there marks a breaking change.

## area

Add one when you file an issue, or more when it spans several parts.

| Label | Covers |
| --- | --- |
| `area:host` | `host` |
| `area:signing` | `signer`, `tx`, `keys`, `crypto`, `address` |
| `area:chain` | `chain-client`, `descriptors` |
| `area:contracts` | `contracts` |
| `area:statement-store` | `statement-store` |
| `area:storage` | `cloud-storage`, `local-storage` |
| `area:individuality` | `individuality`, `reputation` |
| `area:nfts` | `nfts` |
| `area:payments` | `cash-conversion`, merchant payments |
| `area:terminal` | `terminal`, `auth` |
| `area:cards` | `renderer`, `react-renderer` |
| `area:sdk` | the umbrella `sdk`, `errors`, `result`, `logger`, `utils` |
| `area:e2e` | `product-sdk/examples/`, `product-sdk/e2e-support/` |
| `area:docs` | `docs/`, `product-sdk/skills/`, guides outside a package |
| `area:ci` | `.github/` |

Use `sdk`, `e2e`, `docs` and `ci` when the issue is about that part itself. A new `nfts` read that also needs an umbrella export and a skill update is only `area:nfts`.

When a PR merges, the issues it closes get the areas it changed, from [`areas.yml`](./areas.yml). That follows the same rule: `sdk`, `e2e`, `docs` and `ci` are added only when the PR touches no other area and the issue has none yet. A PR across more than three of the other areas adds none. Only `Closes #12` and other closing references count, and nothing is ever removed.

A new package needs a line in `areas.yml`, or the Lint & Format check fails.

## needs

Remove it once it's resolved.

| Label | Means |
| --- | --- |
| `needs:decision` | Waiting on a decision, not on work |
| `needs:spec` | Accepted, but nothing is built until a design is agreed |
| `needs:info` | Waiting on the reporter for repro steps, versions or logs |
| `needs:upstream` | Waiting on a change outside this repo, such as truapi, a host or a runtime. Link it in a comment |

## status

Set from the reviews on every push, approval, change request and dismissal. A draft has none.

| Label | Means |
| --- | --- |
| `status:waiting-on-review` | Nobody has approved it or requested changes yet |
| `status:waiting-on-author` | A reviewer requested changes. It stays until that reviewer approves or the review is dismissed |
| `status:ready-to-merge` | Approved. Its checks may still be running, and a later push keeps the approval |
| `status:blocked` | Can't move until something else lands. Say what in a comment |

You set and remove `status:blocked` by hand, and the status isn't changed while it's on. Removing it sets the status again.

## size

Set from the lines added and removed, and updated on every push. Lockfiles, changelogs, `bundle-size.json` and generated descriptor files don't count. The Version Packages PR gets no size.

| Label | Lines |
| --- | --- |
| `size:XS` | under 50 |
| `size:S` | 50 to 199 |
| `size:M` | 200 to 499 |
| `size:L` | 500 to 999 |
| `size:XL` | 1000 to 1999 |
| `size:XXL` | 2000 or more |

`size:XL` and `size:XXL` are a prompt to split the PR. If it can't be split, say why in the description.

A PR from a fork gets no `status:` or `size:`, and adds no area, because its workflows can't write labels. A PR with merge conflicts keeps the labels it has until they're resolved, because GitHub doesn't run its workflows.

## ci

Each starts a run when it's added. [`RELEASES.md`](../product-sdk/RELEASES.md#dev-cuts-of-a-pr) has the details.

| Label | Runs |
| --- | --- |
| `ci:dev-publish-0` to `ci:dev-publish-4` | Publishes the PR's packages under the `dev` npm tag. Use the next number for each new cut |
| `ci:release-gate` | Runs polkadot-pop-e2e's release gate on the PR's packages without publishing them |

## Outside the families

Automation matches these by name, so they keep plain names:

- `dependencies`: on the PRs from Dependabot, the truapi bump and the descriptors refresh.
- `truapi-release`: trinity-user-agents adds it to the issue it opens for each release.
- `runtime-break`: a runtime change breaks the SDK. A PR that closes such an issue gets a dev cut on every push.

## Changing a label

Edit `labels.yml` in a PR. The PR's "Sync labels" run lists what will change, and merging applies it.

- **Rename:** put the old name under `previously`. Everything that carries the label keeps it.
- **Delete:** move it under `retired` with a reason.
- **Used by automation:** change the workflow, script or doc that names the label in the same PR.

To see the plan locally, run `node .github/scripts/sync-labels.mjs`. It only reads. Never pass `--apply`.
