# @parity/product-sdk-cash-conversion

Convert an asset on Asset Hub into CASH on People, and back.

The package hard-codes no network and no asset. The caller supplies the chain client it got from
the host and each asset by its XCM location, and the package finds the network's stack from the
Asset Hub that client is connected to. The package does not connect to a chain, hold a key or
keep state.

## Installation

```bash
pnpm add @parity/product-sdk-cash-conversion
```

## Quick start

```ts
import { getChainAPI } from "@parity/product-sdk-chain-client";
import {
    assetHubLocal,
    canConvert,
    chooseCashTransfer,
    conversionNetwork,
    readAssetFacts,
} from "@parity/product-sdk-cash-conversion";

const chain = await getChainAPI();

const network = await conversionNetwork(chain);
if (!network.ok) throw network.error;

const usdt = await readAssetFacts(chain, assetHubLocal(1984));
if (usdt.ok && canConvert(usdt.value)) {
    console.log(`${usdt.value.symbol} can be converted into CASH`);
}

const transfer = await chooseCashTransfer(chain, network.value);
if (transfer.ok) console.log(`CASH crosses to People by ${transfer.value}`);
```

## The chain client

Every function that reads a chain takes `chain` as its first argument: the client `getChainAPI()`
returns. That client keys Asset Hub as `assetHub` and People as `individuality`, and holds the
papi client of each under `raw`. A function's type names only the part it reads, so any object
with that part passes, such as a client built with `createChainClient` under the same keys.

## The network

`conversionNetwork(chain)` returns what a conversion needs to know about the network: the Asset
Hub and People chains by genesis hash and parachain id, the asset CASH is backed by as each of the
two chains keys it, and the instance of Coinage on People. It reads the genesis hash of the Asset
Hub `chain` is connected to and finds that network's stack among those
`@parity/product-sdk-descriptors` carries.

On a network that package does not carry, pass the network's Trinity stack descriptor as well:
`conversionNetwork(chain, descriptor)`. A `Descriptor` read with `@parity/trinity-stack` passes as
it is. A descriptor of another Asset Hub than the connected one is refused.

## Assets

An asset is named by its XCM `Location`. `NATIVE` is the relay chain's token, `assetHubLocal(id)`
is an asset of Asset Hub's pallet-assets, and `localAssetId(location)` gives that id back, or
`undefined` for any other location. The `Junction`, `Junctions` and `NetworkId` types are for a
location built by hand, such as a foreign asset's.

`readAssetFacts(chain, location)` reads the asset's symbol, decimals and minimum balance,
whether an empty account can receive it, and whether it has a pool with the native. It reads
pallet-assets or pallet-foreign-assets, as the location decides. `canConvert(facts)` is true when
an empty account can receive the asset and a pool prices it. It does not say the pool holds enough
for an amount: a quote does.

`priceNativeFeeIn(chain, location, fee)` gives what a native fee costs in an asset when the
transaction pays it in that asset, the pool's own fee included.

## CASH between the two chains

`chooseCashTransfer(chain, network)` reads from the XCM trust of the two runtimes whether CASH
crosses between Asset Hub and People as a `"teleport"` or as a `"reserve"` transfer from Asset
Hub. It asks the papi clients under `chain.raw`, not the typed APIs. Asset Hub must answer. When
People cannot, nothing on People backs the result, and a dry run of the transfer there is what
confirms it.

## Balances on People

`peopleNativeBalance(chain, address)` reads an account's free native balance, and
`peopleAssetBalance(chain, location, address)` what it holds of an asset, `0n` when nothing.

## Reads answer from the best block

`readAssetFacts`, `priceNativeFeeIn` and the two balance reads take `{ at }` as their last
argument, as papi does: `"finalized"` or a block hash reads another block.

## Errors

The functions that read a chain or a descriptor return a `Result` from `@parity/result`: check
`ok`, then take `value` or `error`. The pure helpers return plain values, and throw on input they
cannot read, such as an asset id that is not a whole number.

| Error | When |
| --- | --- |
| `StackDescriptorError` | `conversionNetwork`: no known stack has the connected Asset Hub, the descriptor is of another Asset Hub, or the stack does not have exactly one Asset Hub chain and one People chain with parachain ids, a single payment asset in Asset Hub's pallet-assets, and Coinage on People |
| `NoCashTransferError` | `chooseCashTransfer`: the runtimes trust neither a teleport nor a reserve transfer of CASH |
| `CashConversionError` | Any other failure, such as a chain read that did not answer, kept as its `cause`. The base class of the two above |

All three pass `isSdkError` from `@parity/product-sdk-errors`.
