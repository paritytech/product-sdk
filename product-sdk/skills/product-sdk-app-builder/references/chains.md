# Chains Reference

## Environments

The SDK supports four environments, each with its own set of chains, read from that network's signed Trinity stack:

| Environment | Asset Hub | Bulletin | Individuality |
|-------------|-----------|----------|---------------|
| **polkadot** (mainnet) | Yes | Yes | Yes, without the testnet-only pallets |
| **paseo** (Paseo Next v2) | Yes | Yes | Yes |
| **previewnet** (a step ahead of paseo) | Yes | Yes | Yes |
| **devnet** (public Paseo testnet) | Yes | Yes | Yes |

> **Polkadot People runs no `Game`, `Score`, `Airdrop`, `PeopleAirdrops` or `ProofOfInk` pallet.** `getChainAPI("polkadot")` is typed from Polkadot's own descriptors and `getChainAPI()` as any environment's client, so an individuality read that uses one of them does not compile against either. A read from `@parity/product-sdk-individuality` that still reaches such a chain at runtime fails with `IndividualityChainEntryError`, with the entry and the network; a direct read through the typed API throws polkadot-api's own error.

Each environment's genesis hashes, parachain ids, payment asset, Coinage instance, Bulletin RPC endpoints, dotNS TLD and dotNS addresses come from its signed stack, exported by `@parity/product-sdk-descriptors/stacks` (`STACK_GENESIS`, `STACK_PARA_IDS`, `STACK_PAYMENT_ASSETS`, `STACK_COINAGE`, `STACK_BULLETIN_RPCS`, `STACK_TLDS`, `STACK_DOTNS`). `BULLETIN_RPCS` from `@parity/product-sdk-host` lists the Bulletin endpoints per environment.

## Chain Properties

### Paseo Asset Hub

- **Chain ID**: `paseo_asset_hub`
- **Token**: PAS (testnet DOT)
- **Decimals**: 10
- **RPC**: `wss://paseo-asset-hub-next-rpc.polkadot.io`
- **Features**: Native balances, assets, NFTs, smart contracts (pallet-revive)

### Paseo Bulletin

- **Chain ID**: `paseo_bulletin`
- **Token**: None (no native token)
- **RPC**: `wss://paseo-bulletin-next-rpc.polkadot.io`
- **Features**: Decentralized data storage, CID-based content addressing

### Paseo Individuality

- **Chain ID**: `paseo_individuality`
- **Token**: None (no native token)
- **RPC**: `wss://paseo-people-next-system-rpc.polkadot.io`
- **Features**: Identity, personhood verification

## Descriptor Imports

### Preset Path (via getChainAPI)

```typescript
import { getChainAPI } from "@parity/product-sdk-chain-client";

// All descriptors loaded automatically for the environment
const client = await getChainAPI("paseo");
// client.assetHub, client.bulletin, client.individuality available
```

### BYOD Path (selective imports)

```typescript
import { createChainClient } from "@parity/product-sdk-chain-client";
import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import { paseo_bulletin } from "@parity/product-sdk-descriptors/paseo-bulletin";

// Only import what you need
const client = await createChainClient({
    chains: { assetHub: paseo_asset_hub, bulletin: paseo_bulletin },
});
```

## Available Descriptor Packages

| Chain | Import Path | Bundle Size |
|-------|-------------|-------------|
| Paseo Asset Hub | `@parity/product-sdk-descriptors/paseo-asset-hub` | ~1.2 MB |
| Polkadot Asset Hub | `@parity/product-sdk-descriptors/polkadot-asset-hub` | ~1.2 MB |
| Polkadot Bulletin | `@parity/product-sdk-descriptors/polkadot-bulletin` | |
| Polkadot Individuality | `@parity/product-sdk-descriptors/polkadot-individuality` | |
| Paseo Bulletin | `@parity/product-sdk-descriptors/paseo-bulletin` | ~912 KB |
| Paseo Individuality | `@parity/product-sdk-descriptors/paseo-individuality` | ~800 KB |

Each descriptor pins `descriptor.genesis` to the live chain instance it
targets.

## SS58 Prefixes

| Network | Prefix | Example |
|---------|--------|---------|
| Generic Substrate | 42 | `5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY` |
| Polkadot | 0 | `15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5` |

Use `@parity/product-sdk-address` to convert between formats:

```typescript
import { normalizeSs58 } from "@parity/product-sdk-address";

const polkadotAddr = normalizeSs58(genericAddr, 0);
```
