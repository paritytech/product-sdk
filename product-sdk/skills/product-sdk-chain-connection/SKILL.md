---
name: product-sdk-chain-connection
description: >
  Use when connecting to Polkadot chains, querying chain state, subscribing to
  storage, working with typed APIs, or choosing between preset and BYOD paths.
  Covers @parity/product-sdk-chain-client and @parity/product-sdk-descriptors.
---

# Product SDK Chain Connection

`@parity/product-sdk-chain-client` provides typed access to Polkadot parachains via polkadot-api (PAPI). It offers two paths: **preset** (zero-config for known environments) and **BYOD** (bring your own descriptors for custom setups).

## Quick Start: Preset Path

```typescript
import { getChainAPI } from "@parity/product-sdk-chain-client";

// Inside a container, omit the environment: the host reports which chains it
// serves and the matching descriptors are loaded for you.
const client = await getChainAPI();

// Pin it explicitly when you need a specific environment, or when the host
// predates chain discovery (where the zero-arg form throws).
const paseo = await getChainAPI("paseo");

// Query balance
const account = await client.assetHub.query.System.Account.getValue(
    "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
);
console.log("Free balance:", account.data.free);

// Clean up
client.destroy();
```

## Quick Start: BYOD Path

```typescript
import { createChainClient } from "@parity/product-sdk-chain-client";
import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";

const client = await createChainClient({
    chains: { assetHub: paseo_asset_hub },
});

const account = await client.assetHub.query.System.Account.getValue(
    "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY"
);

client.destroy();
```

## Preset vs BYOD

| | `getChainAPI` (Preset) | `createChainClient` (BYOD) |
|---|---|---|
| **When** | Known environments (polkadot, paseo, previewnet, devnet), or whatever the host reports when called with no argument | Custom chains or a subset of chains, as long as the host routes them |
| **Descriptors** | Built-in, lazy-loaded | You import and provide them |
| **Chains** | Always assetHub + bulletin + individuality | Any combination you choose |
| **Bundle size** | Slightly larger (~6.3 MB for all 3 chains) | Minimal (only what you import) |

**Use `getChainAPI`** when you want zero-config connection to a standard environment.

**Use `createChainClient`** when you need:
- Only one chain (e.g., just Asset Hub for contracts)
- Chains not in the preset list, and the host routes them
- Minimal bundle size

**Descriptors decide what is typed, the host decides what is reachable.** There is no
WebSocket fallback, so check with `isChainSupported(genesisHash)` from `@parity/product-sdk-host`.

## Querying Chain State

### Single Value

```typescript
// Get current block number
const blockNumber = await client.assetHub.query.System.Number.getValue();

// Get account info
const account = await client.assetHub.query.System.Account.getValue(address);
```

### With Arguments

```typescript
// Get specific asset balance
const balance = await client.assetHub.query.Assets.Account.getValue(
    assetId,
    address
);
```

### Subscriptions

```typescript
// Subscribe to balance changes
const unsubscribe = client.assetHub.query.System.Account.watchValue(
    address,
    (account) => {
        console.log("Balance changed:", account.data.free);
    }
);

// Later: stop subscription
unsubscribe();
```

### Multiple Entries

```typescript
// Get all entries in a storage map
const entries = await client.assetHub.query.System.Account.getEntries();
for (const [key, value] of entries) {
    console.log(key, value.data.free);
}
```

## Raw API Access

For advanced use cases (like creating ContractRuntime for contracts), access the raw PAPI client:

```typescript
import { createContractRuntime } from "@parity/product-sdk-contracts";

const runtime = createContractRuntime(client.raw.assetHub, { atBest: true });
```

`client.raw.<name>` is the product's single `PolkadotClient` for that chain, shared by every
`createChainClient` config and SDK package that uses the chain. Never call `.destroy()` on it
directly: that closes the chain for all of them. Release your hold with `client.destroy()`.

## One Follow Per Chain

The host allows a product only a few `chainHead_v1_follow` subscriptions per chain, and each
polkadot-api client holds one. `createChainClient` therefore keeps one client per chain for the
whole product: configs that include the same chain share it, and the chain closes only when the
last `ChainClient` holding it is destroyed. Don't build your own client from `getHostProvider`
for a chain you already reach through `createChainClient` or `getClient`; outside production
builds the host provider logs an error when a second client in the product follows a chain
another client already follows.

## Environment Support

| Environment | Asset Hub | Bulletin | Individuality |
|-------------|-----------|----------|---------------|
| **polkadot** (mainnet) | Yes | Yes | Yes, without the testnet-only pallets |
| **paseo** (Paseo Next v2) | Yes | Yes | Yes |
| **previewnet** (a step ahead of paseo) | Yes | Yes | Yes |
| **devnet** (public Paseo testnet) | Yes | Yes | Yes |

> **Polkadot People runs no `Game`, `Score`, `Airdrop`, `PeopleAirdrops` or `ProofOfInk` pallet.** `getChainAPI("polkadot")` is typed from Polkadot's own descriptors and `getChainAPI()` as any environment's client, so an individuality read that uses one of them does not compile against either. A read from `@parity/product-sdk-individuality` that still reaches such a chain at runtime fails with `IndividualityChainEntryError`, with the entry and the network; a direct read through the typed API throws polkadot-api's own error.

Call `getChainAPI()` with no argument to derive the environment from the host instead of
hard-coding it. The host reports a genesis hash per chain role (`AssetHub`, `Bulletin`,
`People`) and the environment is the bundle whose asset hub genesis matches, so a host on
its own network id still resolves correctly. An explicit environment is cross-checked the
same way: it throws `EnvironmentMismatchError` when it is not the network the host runs,
and `GenesisMismatchError` when a bundled descriptor's genesis disagrees with the host
(a stale descriptor bundle, for example after a testnet reset).

> **`"paseo"` is not the public Paseo testnet.** It targets the Paseo Next v2 chain
> instances (`*-next-*.polkadot.io`). For the community-run products devnet on the
> long-lived Paseo testnet system chains (Asset Hub 1000, People 1004, Bulletin 1010),
> use `"devnet"`. Endpoint selection is host-owned: descriptors pin chain identity
> (genesis hash) and the host container picks the RPC — there is no standalone
> (non-host) transport path.

## Cleanup

Destroy a client when done. That gives back its hold on each chain, and a chain closes once no
other client holds it:

```typescript
// Single client
client.destroy();

// All clients (useful in tests)
import { destroyAll } from "@parity/product-sdk-chain-client";
destroyAll();
```

## Common Mistakes

1. **Forgetting `await`** — `getChainAPI()` and `createChainClient()` return Promises.

2. **Calling testnet-only individuality reads on polkadot** — the game, score and airdrop reads need pallets Polkadot People does not run; they do not compile against a `getChainAPI("polkadot")` client, and the zero-argument form, typed as paseo, fails at runtime with `IndividualityChainEntryError`.

3. **Not cleaning up** — Call `client.destroy()` when done to release the chains it holds; a chain closes once no other client holds it.

4. **Barrel importing descriptors** — Use subpath imports: `@parity/product-sdk-descriptors/paseo-bulletin`, NOT `@parity/product-sdk-descriptors`.

5. **Missing polkadot-api** — It's a peer dependency. Always install it alongside chain-client.

6. **Building an extra client for a chain you already have** — `createClient(await getHostProvider(genesis))` opens another follow on the chain. Use `createChainClient` or `getClient(descriptor)` so the product shares one client per chain.

## Reference Files

- [Chain Client API](references/chain-client-api.md) - Full API surface
- [Descriptors Guide](references/descriptors-guide.md) - Working with chain descriptors
- [Examples](references/examples.md) - Common usage patterns
