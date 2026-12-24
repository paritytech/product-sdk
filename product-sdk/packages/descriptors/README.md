# @parity/product-sdk-descriptors

PAPI-generated chain descriptors for the Polkadot ecosystem. These provide fully typed APIs for interacting with specific chains.

## Supported Chains

| Chain | Import Path | Network |
|-------|-------------|---------|
| Polkadot Asset Hub | `@parity/product-sdk-descriptors/polkadot-asset-hub` | Production |
| Polkadot Bulletin | `@parity/product-sdk-descriptors/polkadot-bulletin` | Production |
| Polkadot Individuality | `@parity/product-sdk-descriptors/polkadot-individuality` | Production |
| Paseo Asset Hub | `@parity/product-sdk-descriptors/paseo-asset-hub` | Testnet |
| Paseo Bulletin | `@parity/product-sdk-descriptors/paseo-bulletin` | Testnet |
| Paseo Individuality | `@parity/product-sdk-descriptors/paseo-individuality` | Testnet |
| Devnet Asset Hub | `@parity/product-sdk-descriptors/devnet-asset-hub` | Paseo testnet (products devnet) |
| Devnet Bulletin | `@parity/product-sdk-descriptors/devnet-bulletin` | Paseo testnet (products devnet) |
| Devnet Individuality | `@parity/product-sdk-descriptors/devnet-individuality` | Paseo testnet (products devnet) |
| Previewnet Asset Hub | `@parity/product-sdk-descriptors/previewnet-asset-hub` | Testnet |
| Previewnet Bulletin | `@parity/product-sdk-descriptors/previewnet-bulletin` | Testnet |
| Previewnet Individuality | `@parity/product-sdk-descriptors/previewnet-individuality` | Testnet |

## Which network does each descriptor target?

- **`paseo-*` targets Paseo Next v2** (`*-next-*.polkadot.io` chain instances), not the
  long-lived public Paseo testnet. This was a deliberate migration when Paseo Next v1
  shut down (see `packages/chain-client/CHANGELOG.md`, the 1cc3790 entry) — per the
  Paseo team, Next v2 is the successor instance, so the `paseo` name followed it.
- **`devnet-*` targets the public Paseo testnet** system chains (Asset Hub 1000,
  People 1004, Bulletin 1010) — the community-run "products devnet" operated by the
  Polkadot Community Foundation.

The `wsUrl` in each chain's `.papi/polkadot-api.json` is used **only at descriptor
generation time** (fetching metadata, pinning `genesis`/`codeHash`). At runtime the
SDK never dials these URLs: all connections route through the host container, which
selects the RPC endpoint for a given genesis hash. There is no standalone (non-host)
transport path in the SDK.

## Trinity stacks

`.trinity/` contains a signed copy of each network's [Trinity stack descriptor](https://github.com/paritytech/trinity-user-agents/blob/main/docs/rfcs/trinity-stack-descriptor.md): `polkadot`, `paseo-next-v2` (the `paseo-*` chains), `previewnet` and `pcf-devnet` (the `devnet-*` chains). `pnpm build` verifies each copy against the key in its link and writes two modules from them:

- `@parity/product-sdk-descriptors/stacks` exports `ENVIRONMENTS` (`polkadot`, `paseo`, `previewnet`, `devnet`), the `Environment` type, `environmentOfGenesis(role, genesisHash)`, and, keyed by environment: `STACK_NAMES`, the name of its stack; `STACK_GENESIS`, the genesis hash of its `AssetHub`, `People` and `Bulletin` chains; `STACK_PARA_IDS`, the parachain id of its `AssetHub` and `People` chains; `STACK_PAYMENT_ASSETS`, the asset a wallet pays in, by chain, pallet and id; `STACK_COINAGE`, the chain and pallet instance Coinage runs on; `STACK_BULLETIN_RPCS`, its Bulletin RPC endpoints; `STACK_TLDS`, its dotNS TLD; and `STACK_DOTNS`, its dotNS contract addresses. These are plain values, so a bundle that imports them does not load a descriptor reader.
- `@parity/product-sdk-descriptors/stacks/signed` exports `stacks`, the module `trinity-stack generate` writes: each stack's pointer and signed descriptor by stack name, for a host that runs a stack. Its types come from `@parity/trinity-stack`, an optional peer dependency that a consumer of this subpath installs.

The build fails when a chain's pinned `genesis` differs from its stack's: `chains/<environment>-<chain>/.papi/polkadot-api.json` is compared with the stack's `AssetHub` (`asset-hub`), `Bulletin` (`bulletin`) or `People` (`individuality`) chain.

`pnpm stacks:update` fetches each stack from its link and writes a newer signed copy when there is one; it exits 2 when a copy changed. `pnpm exec trinity-stack add <name>` adds a known stack.

## Usage

```typescript
import { polkadot_asset_hub } from "@parity/product-sdk-descriptors/polkadot-asset-hub";
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";

// Create a typed client for Polkadot Asset Hub
const client = createClient(
  getWsProvider("wss://polkadot-asset-hub-rpc.polkadot.io")
);

const api = client.getTypedApi(polkadot_asset_hub);

// Now you have full type safety for all chain operations
const balance = await api.query.System.Account.getValue(address);
```

## Regenerating Descriptors

`pnpm generate` regenerates the descriptors from the metadata already pinned under `.papi/metadata/`. It does not contact a chain.

To fetch the latest metadata from a live chain and re-pin its `codeHash` and `genesis`, run `papi update` in that chain directory:

```bash
cd chains/paseo-asset-hub
npx papi update paseo_asset_hub --config .papi/polkadot-api.json --skip-codegen
```

This rewrites the `.scale` blob and the chain config. The CLI writes the config with two-space indentation, so restore the four-space indentation the repo uses.

To compile the generated TypeScript:

```bash
pnpm build
```

`pnpm build` skips a chain whose `generated/dist` already exists, so remove that directory for every chain you refreshed first.

## Adding a New Chain

1. Create a directory under `chains/` called `<environment>-<chain>`, where `<chain>` is `asset-hub`, `bulletin` or `individuality`, so the build can check its genesis against the environment's stack:
   ```bash
   mkdir -p chains/polkadot-bulletin/.papi
   ```

2. Create the PAPI config file `chains/polkadot-bulletin/.papi/polkadot-api.json`:
   ```json
   {
     "version": 0,
     "descriptorPath": "generated",
     "entries": {
       "polkadot_bulletin": {
         "wsUrl": "wss://bulletin-rpc.polkadot.io",
         "metadata": "../../.papi/metadata/polkadot_bulletin.scale"
       }
     }
   }
   ```

3. Copy `package.json`, `tsconfig.json`, `generated/.gitignore` and `generated/package.json` from an existing chain, and set the chain name in `package.json`.

4. Add the export to the main `package.json`, and the chain to `CHAINS` in `scripts/build.sh`:
   ```json
   "./polkadot-bulletin": {
     "types": "./chains/polkadot-bulletin/generated/dist/index.d.ts",
     "import": "./chains/polkadot-bulletin/generated/dist/index.js"
   }
   ```

5. Fetch the metadata and pin `genesis` and `codeHash` from the chain directory with `npx papi update polkadot_bulletin --config .papi/polkadot-api.json --skip-codegen`, restore the four-space indentation from `product-sdk/` with `npx biome format --write packages/descriptors/chains/*/.papi/polkadot-api.json`, then run `pnpm build`.

## Detecting Drift

PAPI's bundled type bindings are a frozen snapshot of the metadata `papi update` last fetched. When a chain runtime upgrades, the bundled descriptors go stale. PAPI then either errors with `Incompatible runtime entry RuntimeCall(...)` or silently mis-decodes a subscription so it never emits an event.

The [`product-sdk: Descriptors drift`](../../../.github/workflows/product-sdk-descriptors-drift.yml) workflow catches this before E2E does. It runs daily, connects to each chain's RPC via `papi update --skip-codegen`, and compares the live `codeHash` and `genesis` against what's pinned in `chains/*/.papi/polkadot-api.json`.

When a chain drifts, the workflow opens a PR from the `auto/descriptors-refresh` branch that re-pins every drifting chain, rebuilds the bindings and adds a changeset. The changeset is `minor`, with `@parity/product-sdk` at `minor` too, when a re-pinned chain's metadata adds, removes or changes a storage item, call, event, error, constant, view function or runtime API against `main`, compared by polkadot-api's checksums, and `patch` otherwise. A chain whose comparison fails counts as changed. The PR body lists each drifting chain with its old and new `genesis` or `codeHash`, each chain whose API changed with the counts, each chain whose comparison failed, the chains whose RPC did not respond, and the files that still hardcode a reset chain's old genesis.

When the package has signed stack copies under `.trinity/`, each run also refreshes them with `pnpm stacks:update`, so a stack change alone, such as a new RPC endpoint or rotated dotNS addresses, opens the same refresh PR. A stack that fails to update is listed like a chain whose RPC did not respond.

### Before merging a refresh PR

1. If the PR body reports that the bindings fail to build, the runtime change needs code changes: push them to the PR branch.
2. Update the files the PR body lists for a reset chain's old genesis.
3. CI runs `E2E Tests` on the PR, but it isn't a required check, so confirm that `E2E Tests` and `product-sdk: Build`, including its Typecheck step, are green before merging. When one of them is red, push the consumer fix to the PR branch, since drift can hide a break such as a renamed pallet.
4. The workflow sets the changeset's level from the metadata comparison.

Scheduled runs leave the branch alone while its PR is open, so fixes pushed to it stay. Merging or closing the PR resumes them. Running the workflow by hand rebuilds the branch from `main` and drops anything pushed to it. A run without drift closes an open refresh PR, for example after `main` was re-pinned in another PR, unless the PR changes a chain or stack copy that the run could not probe.
