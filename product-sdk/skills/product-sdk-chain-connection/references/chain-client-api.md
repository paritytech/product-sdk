# Chain Client API Reference

Package: `@parity/product-sdk-chain-client`

## getChainAPI

Create a chain client for a preset environment with zero configuration.

```typescript
// Derive the environment from the host via chain discovery
async function getChainAPI(): Promise<AnyPresetClient>
// Or pin it explicitly
async function getChainAPI<E extends Environment>(env: E): Promise<ChainClient<PresetChains<E>>>
```

**Parameters:**
- `env` - Environment name: `"polkadot"`, `"paseo"`, `"previewnet"` or `"devnet"`. Omit it to
  derive the environment from the host, by matching the host's asset hub genesis hash
  against the bundled descriptors. The zero-arg form is the recommended path inside a
  container. It is typed as `AnyPresetClient`, the client of any environment, so only
  what every environment has type-checks: a read only some networks run, such as `Game`,
  needs an explicit environment such as `getChainAPI("paseo")`.

**Returns:** A `ChainClient` with typed APIs for all chains in the environment.

**Throws:**
- `EnvironmentMismatchError` if the explicit environment is not the one the host runs.
- `GenesisMismatchError` if a bundled descriptor's genesis hash disagrees with the host,
  for example after a testnet reset with a stale descriptor bundle.
- A plain `Error` if the zero-arg form is used where discovery is unavailable: outside a
  container, or on a host predating discovery. Pass an explicit environment there.

```typescript
import { getChainAPI } from "@parity/product-sdk-chain-client";

// Inside a container, let the host pick the environment
const client = await getChainAPI();

// Or pin it: await getChainAPI("paseo")

// Access typed APIs
client.assetHub.query.System.Account.getValue(address);
client.bulletin.query.TransactionStorage.BytesFee.getValue();
client.individuality.query.Identity.IdentityOf.getValue(address);

// Access raw PAPI clients
client.raw.assetHub;
client.raw.bulletin;

// Cleanup
client.destroy();
```

---

## createChainClient

Create a chain client with custom chains (BYOD path).

```typescript
async function createChainClient<C extends ChainMap>(config: ChainClientConfig<C>): Promise<ChainClient<C>>
```

**Parameters:**
- `config.chains` - Object mapping chain names to descriptors

**Returns:** A `ChainClient` with typed APIs for the specified chains.

```typescript
import { createChainClient } from "@parity/product-sdk-chain-client";
import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import { paseo_bulletin } from "@parity/product-sdk-descriptors/paseo-bulletin";

const client = await createChainClient({
    chains: {
        assetHub: paseo_asset_hub,
        bulletin: paseo_bulletin,
    },
});

// Only the specified chains are available
client.assetHub.query.System.Account.getValue(address);
client.bulletin.query.TransactionStorage.BytesFee.getValue();

client.destroy();
```

`destroy()` gives back this client's hold on each of its chains. A chain another
`createChainClient` call also holds stays open until that client is destroyed too. Calling
`destroy()` twice is safe.

---

## destroyAll

Destroy all active chain clients. Useful for cleanup in tests.

```typescript
function destroyAll(): void
```

## getClient

The product's shared `PolkadotClient` for a chain, looked up by its descriptor's genesis hash.
Throws when the chain is not connected, or when the `createChainClient` call connecting it has
not resolved yet. Don't call `.destroy()` on it: every client that uses the chain shares it.

```typescript
function getClient(descriptor: ChainDefinition): PolkadotClient
```

## isConnected

Whether the product's client for a chain exists and is ready. Synchronous, no side effects.

```typescript
function isConnected(descriptor: ChainDefinition): boolean
```

```typescript
import { destroyAll } from "@parity/product-sdk-chain-client";

afterAll(() => {
    destroyAll();
});
```

---

## ChainClient

The chain client interface returned by `getChainAPI` and `createChainClient`.

```typescript
interface ChainClient<C extends ChainMap> {
    // Typed APIs for each chain (e.g., client.assetHub)
    [chainName: string]: TypedApi<Descriptor>;

    // Raw PAPI clients for advanced use. Each is the product's one client for
    // that chain, shared with every other config that uses the chain; calling
    // `.destroy()` on it directly closes the chain for all of them.
    raw: {
        [chainName: string]: PolkadotClient;
    };

    // Release this client's hold on its chains
    destroy(): void;
}
```

### Query Methods

Each typed API provides query methods for reading chain state:

```typescript
// Get single value
const value = await client.assetHub.query.System.Number.getValue();

// Get value with arguments
const account = await client.assetHub.query.System.Account.getValue(address);

// Subscribe to changes
const unsub = client.assetHub.query.System.Account.watchValue(address, (value) => {
    console.log("Updated:", value);
});

// Get all entries in a storage map
const entries = await client.assetHub.query.System.Account.getEntries();

// Get entries with partial key
const filtered = await client.assetHub.query.Assets.Account.getEntries(assetId);
```

### Transaction Methods

Each typed API provides transaction builders:

```typescript
// Build a transaction (does not submit)
const tx = client.assetHub.tx.Balances.transferKeepAlive({
    dest: recipientAddress,
    value: 1_000_000_000_000n,
});

// Submit with @parity/product-sdk-tx
import { submitAndWatch } from "@parity/product-sdk-tx";
const result = await submitAndWatch(tx, signer, { waitFor: "finalized" });
// Returns a Result — branch on .ok before reading the TxResult.
if (!result.ok) throw result.error;
const { block, txHash } = result.value;
```

### Constants

Access runtime constants:

```typescript
const existentialDeposit = client.assetHub.constants.Balances.ExistentialDeposit();
```

---

## Types

### Environment

```typescript
type Environment = "polkadot" | "paseo" | "previewnet" | "devnet";
```

### ChainMap

```typescript
type ChainMap = Record<string, Descriptor>;
```

### ChainClientConfig

```typescript
interface ChainClientConfig<C extends ChainMap> {
    chains: C;
}
```

### PresetChains

The chains available for each preset environment:

```typescript
type PresetChains<E extends Environment> = {
    assetHub: TypedApi<AssetHubDescriptor<E>>;
    bulletin: TypedApi<BulletinDescriptor>;
    individuality: TypedApi<IndividualityDescriptor>;
};
```

---

## Re-exports

The package re-exports useful types from polkadot-api:

```typescript
export type { TypedApi, PolkadotClient } from "polkadot-api";
```
