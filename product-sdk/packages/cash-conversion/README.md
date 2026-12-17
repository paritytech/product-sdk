# @parity/product-sdk-cash-conversion

Convert an asset on Asset Hub into CASH on People, and back.

The package hard-codes no network and no asset. The caller supplies a Trinity stack descriptor,
the two chains as APIs it connected itself, and each asset by its XCM location. The package does
not connect to a chain, hold a key or keep state.

## Installation

```bash
pnpm add @parity/product-sdk-cash-conversion
```

## Quick start

```ts
import { createChainClient } from "@parity/product-sdk-chain-client";
import { polkadot_asset_hub } from "@parity/product-sdk-descriptors/polkadot-asset-hub";
import { polkadot_individuality } from "@parity/product-sdk-descriptors/polkadot-individuality";
import {
    assetHubLocal,
    canConvert,
    chooseCashTransfer,
    conversionNetwork,
    readAssetFacts,
} from "@parity/product-sdk-cash-conversion";

const client = await createChainClient({
    chains: { assetHub: polkadot_asset_hub, people: polkadot_individuality },
});

const network = conversionNetwork(descriptor);
if (!network.ok) throw network.error;

const usdt = await readAssetFacts(client.assetHub, assetHubLocal(1984));
if (usdt.ok && canConvert(usdt.value)) {
    console.log(`${usdt.value.symbol} can be converted into CASH`);
}

const transfer = await chooseCashTransfer({
    assetHub: client.raw.assetHub,
    people: client.raw.people,
    network: network.value,
});
if (transfer.ok) console.log(`CASH crosses to People by ${transfer.value}`);
```

`descriptor` is the Trinity stack descriptor of the network the product runs on. A `Descriptor`
read with `@parity/trinity-stack` passes as it is, and `@parity/product-sdk-descriptors` carries
a signed copy of each known stack, which the Trinity stacks section of its README describes.

## The network

`conversionNetwork(descriptor)` returns what a conversion needs to know about the network: the
Asset Hub and People chains by genesis hash and parachain id, the asset CASH is backed by as each
of the two chains keys it, and the instance of Coinage on People.

## Assets

An asset is named by its XCM `Location`. `NATIVE` is the relay chain's token, `assetHubLocal(id)`
is an asset of Asset Hub's pallet-assets, and `localAssetId(location)` gives that id back, or
`undefined` for any other location. The `Junction`, `Junctions` and `NetworkId` types are for a
location built by hand, such as a foreign asset's.

`readAssetFacts(assetHub, location)` reads the asset's symbol, decimals and minimum balance,
whether an empty account can receive it, and whether it has a pool with the native. It reads
pallet-assets or pallet-foreign-assets, as the location decides. `canConvert(facts)` is true when
an empty account can receive the asset and a pool prices it. It does not say the pool holds enough
for an amount: a quote does.

`priceNativeFeeIn(assetHub, location, fee)` gives what a native fee costs in an asset when the
transaction pays it in that asset, the pool's own fee included.

## CASH between the two chains

`chooseCashTransfer` reads from the XCM trust of the two runtimes whether CASH crosses between
Asset Hub and People as a `"teleport"` or as a `"reserve"` transfer from Asset Hub. It takes the
chains' papi clients, not their typed APIs. Asset Hub must answer. When People cannot, nothing on
People backs the result, and a dry run of the transfer there is what confirms it.

## Balances on People

`peopleNativeBalance(people, address)` reads an account's free native balance, and
`peopleAssetBalance(people, location, address)` what it holds of an asset, `0n` when nothing.

## Reads answer from the best block

`readAssetFacts`, `priceNativeFeeIn` and the two balance reads take `{ at }` as their last
argument, as papi does: `"finalized"` or a block hash reads another block.

## Errors

The functions that read a chain or a descriptor return a `Result` from `@parity/result`: check
`ok`, then take `value` or `error`. The pure helpers return plain values, and throw on input they
cannot read, such as an asset id that is not a whole number.

| Error | When |
| --- | --- |
| `StackDescriptorError` | `conversionNetwork`: the descriptor does not have exactly one Asset Hub chain and one People chain with parachain ids, a single payment asset in Asset Hub's pallet-assets, and Coinage on People |
| `NoCashTransferError` | `chooseCashTransfer`: the runtimes trust neither a teleport nor a reserve transfer of CASH |
| `CashConversionError` | Any other failure, such as a chain read that did not answer, kept as its `cause`. The base class of the two above |

All three pass `isSdkError` from `@parity/product-sdk-errors`.
