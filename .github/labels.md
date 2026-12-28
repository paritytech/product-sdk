# Labels

Every label is defined in [`labels.yml`](./labels.yml). Names are `family:value`, and the family says which question the label answers.

| Family | Answers | Goes on |
| --- | --- | --- |
| `area:` | Which part of the SDK is it about? | Issues |
| `needs:` | What is blocking it? | Issues and PRs |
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

## needs

Remove it once it's resolved.

| Label | Means |
| --- | --- |
| `needs:decision` | Waiting on a decision, not on work |
| `needs:spec` | Accepted, but nothing is built until a design is agreed |
| `needs:info` | Waiting on the reporter for repro steps, versions or logs |
| `needs:upstream` | Waiting on a change outside this repo, such as truapi, a host or a runtime. Link it in a comment |

## ci

Each starts a run when it's added. [`RELEASES.md`](../product-sdk/RELEASES.md#dev-cuts-of-a-pr) has the details.

| Label | Runs |
| --- | --- |
| `ci:dev-publish-0` to `ci:dev-publish-4` | Publishes the PR's packages under the `dev` npm tag. Use the next number for each new cut |
| `ci:release-gate` | Runs polkadot-pop-e2e's release gate on the PR's packages without publishing them |

## Outside the families

Automation matches these by name, so they keep plain names:

- `dependencies`: Dependabot adds it to its PRs.
- `truapi-release`: trinity-user-agents adds it to the issue it opens for each release.
- `runtime-break`: a runtime change breaks the SDK. A PR that closes such an issue gets a dev cut on every push.

## Changing a label

Edit `labels.yml` in a PR. The PR's "Sync labels" run lists what will change, and merging applies it.

- **Rename:** put the old name under `previously`. Everything that carries the label keeps it.
- **Delete:** move it under `retired` with a reason.
- **Used by automation:** change the workflow, script or doc that names the label in the same PR.

To see the plan locally, run `python3 .github/scripts/sync-labels.py`. It needs PyYAML and only reads. Never pass `--apply`.
