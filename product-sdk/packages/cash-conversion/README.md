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

A conversion itself is two calls: `quoteFunding` decides what a deposit must be and on what terms,
and `runFunding` converts the deposit once it is asked for. The sections Quoting a conversion and
Running a conversion describe them.

## The chain client

Every function that reads a chain takes `chain`: the client `getChainAPI()` returns. It is the
first argument, or the `chain` entry of a function that takes its arguments as one object, such as
the fee estimators and the dry runs. That client keys Asset Hub as `assetHub` and People as
`individuality`, and holds the papi client of each under `raw`. A function's type names only the
part it reads, so any object with that part passes, such as a client built with
`createChainClient` under the same keys.

## The network

`conversionNetwork(chain)` returns what a conversion needs to know about the network: the Asset
Hub and People chains by genesis hash and parachain id, the asset CASH is backed by as each of the
two chains keys it, the instance of Coinage on People, and the network People names an account
under. It reads the genesis hash of the Asset Hub `chain` is connected to and finds that network's
stack among those `@parity/product-sdk-descriptors` carries. The stack gives all but the last,
which is read from People's `PolkadotXcm.UniversalLocation`: a claim of trapped CASH must name the
account as People does.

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

`quoteExactIn(chain, give, get, amountIn)` gives what an amount buys through the pair's pool, and
`quoteExactOut(chain, give, get, amountOut)` what buys an amount, the pool's fee counted in both.
When the pool gives no price, `quoteExactIn` returns `null`, and `quoteExactOut` and
`priceNativeFeeIn` fail with `NoPoolPriceError`.

## Routes

A route is the tier that converts an asset. The PSM mints CASH against an asset it approves, one
for one less its fee. The pool swaps, fed with the native or with another asset. The direct tier
is for the asset CASH is backed by, which moves as it is.

```ts
const route = await chooseRoute(chain, network.value, {
    direction: "mint",
    internalAmount: cashWanted,
    asset: assetHubLocal(1984),
});
if (!route.ok) throw route.error;
const saved = JSON.stringify(encodeRoute(route.value));

// Later, with no chain to ask.
const resumed = recordedRoute(JSON.parse(saved));
```

`chooseRoute` decides once, at quote time. The native takes the pool, and the asset CASH is backed
by takes the direct tier. Any other asset takes the PSM when its pair is approved and open, has
room for the amount plus a margin, and the amount clears the PSM's minimum. Otherwise it takes the
pool fed with that asset, which `chooseRoute` does not check exists: pass `canConvert` first.
`cashWanted` is the CASH the mint must produce, in base units. For a `"redeem"`, `internalAmount`
is the CASH it burns.

The margin is ten percent of the amount, and at least 1 CASH on a mint or 20 on a redeem.
`marginBps` and `marginFloor` on the query replace either part. With less margin the PSM is chosen
with less room to spare, and the chain refuses the swap when that room is gone by the time it is
submitted.

The caller saves the route and converts with the saved one, so a run that resumes cannot take
another tier than the one quoted. A location holds bigints, which JSON refuses: `encodeRoute`
writes each as `{ "$bigint": "<digits>" }`, and `recordedRoute` reads a route back in that form or
as it was chosen. It refuses a record it would have to guess about.

`routeAsset(route, network)` is the route's asset on Asset Hub. `readRedeemCapacity` reads how
much CASH can still be redeemed against an asset through the PSM, and `mintingOpen` whether the
PSM still mints against it.

## CASH between the two chains

`chooseCashTransfer(chain, network)` reads from the XCM trust of the two runtimes whether CASH
crosses between Asset Hub and People as a `"teleport"` or as a `"reserve"` transfer from Asset
Hub. It asks the papi clients under `chain.raw`, not the typed APIs. Asset Hub must answer. When
People cannot, nothing on People backs the result, and a dry run of the transfer there is what
confirms it.

## Programs

A program is the XCM an account submits on Asset Hub with `PolkadotXcm.execute` to land CASH on
its own People address. Each route has one, with an estimator that measures its fees against the
program itself:

| Route | Builder | Fee estimator |
| --- | --- | --- |
| Pool, fed with the native | `buildFundingProgram` | `estimateFundingProgramFees` |
| Pool, fed with another asset | `buildAssetFundingProgram` | `estimateAssetProgramFees` |
| PSM | `buildPsmBatch`: the mint, then `buildPsmFundingProgram`, in one `Utility.batch_all` | `estimatePsmBatchFees` |
| Direct | `buildDirectFundingProgram` | `estimateDirectProgramFees` |

`sizePsmMint` sizes the mint that pays out a wanted amount of CASH: `psmGrossFor` gives what the
PSM must take in, and `psmMintOut` what it pays out for that. `estimateDestinationFeeCash` measures
what People charges for the program it receives, with a margin on top, and `destinationEarmark`
gives the allowance a program carries for it, its `remoteFeesCash`. `priceDispatchFee` prices a
transaction's dispatch fee in an asset.

`dryRunFundingProgram` and `dryRunPsmBatch` run a program on both chains without submitting it.
They refuse one that a chain rejects, that would trap assets, or that would land less than
`mustLand`.

One account does all of it. It signs on Asset Hub, the CASH lands on it on People, and a program
that refunds unspent fees refunds them to it on Asset Hub. `beneficiaryHex` is that account's
public key, and `from` in the dry runs is its address.

## Traps

When the deposit on People fails, the CASH stays in a trap there under the account's own claim,
and `PolkadotXcm.claim_assets` signed by the account takes it back. `findTrap` looks for that
trap: `sent` is the CASH the program sent and `span` how far from it to look, each way, since
People may have charged a fee before the failure. `mustLand` is what the program had to land. A
trap People reports in an event counts only when its amount is no more than `span` short of that,
so a trap someone else files under the account's key has to hold about as much to pass for the
program's. Each call reads People's whole `PolkadotXcm.AssetTraps` map, which holds every
unclaimed trap on the chain.

## A deposit on Asset Hub

`readDeposit(chain, location, address)` reads what an account holds of an asset on Asset Hub, `0n`
when nothing. Of the native it is what the account can send: the free balance less the larger of
what a freeze and the existential deposit hold back. The existential deposit is held back while the
chain keeps the account open, which a holding of another asset can do, and always with
`{ keepAlive: true }`. Of any other asset it is the holding in pallet-assets or
pallet-foreign-assets. All of it reads as the deposit, so the account is one that holds nothing of
the asset but what it was sent to convert.

## Balances on People

`peopleNativeBalance(chain, address)` reads an account's free native balance, and
`peopleAssetBalance(chain, location, address)` what it holds of an asset, `0n` when nothing.

## Sizing a deposit

`sizeFunding` works out the deposit a route asks for so that a target of CASH lands on People.

```ts
if (!transfer.ok) throw transfer.error;

const sizing = await sizeFunding({
    chain,
    network: network.value,
    transfer: transfer.value,
    feePayer,
    route: route.value,
    target: cashWanted,
    slippageBps: 100n,
});
if (!sizing.ok) throw sizing.error;
```

`askedDeposit` is the amount to ask for, in the route's asset. The sizing also carries the figures
the conversion is then held to, which the caller keeps with the route and hands to the tick. Every
fee in it is read from the two chains, against the program the deposit will go through. `feePayer`
is the transaction creator the dispatch fees are priced for: the account's own, or a fake one of
its key type, since the fee does not depend on the account's balance.

`slippageBps` is the headroom asked over a pool's quote, in basis points, so that a deposit still
converts when the pool has moved a little since it was sized. It has no default, and the PSM and
direct tiers, whose rate does not move, do not use it. On the pool tier fed with the native it is
also the slack over the program's fees, which that tier asks as measured. The ask carries the
existential deposit and one more dispatch fee for an account the chain keeps open, and at zero a
fee that has risen is covered only by what the account does not need of them.

`quoteDepositValue` prices a deposit that is already on the account. It takes `deposit` in place
of the target, and `claimUnit`, the unit its answer is counted in, in CASH's base units. `receive`
is the CASH the deposit converts to on the route, rounded down to a whole number of `claimUnit`,
and the other figures are what a conversion of exactly that deposit is held to. Here `slippageBps`
is the share kept back from a pool's quote. It answers `null` when the deposit does not cover its
own fees, or when less than one `claimUnit` would arrive.

Both fail with `NoPoolPriceError` when a pool gives no price for the conversion or for its fees,
and `sizeFunding` with `TargetBelowFeesError` when the target is too small to cover the program's
own fees.

## Quoting a conversion

`quoteFunding` takes the steps above in one call, and returns what the conversion is then held to
as one value to save.

```ts
const quote = await quoteFunding({
    chain,
    asset: assetHubLocal(1984),
    target: cashWanted,
    slippageBps: 100n,
    feePayer,
});
if (!quote.ok) throw quote.error;
const saved = JSON.stringify(encodeQuote(quote.value));

// Later, with no chain to ask.
const resumed = recordedQuote(JSON.parse(saved));
```

It reads the network and how CASH crosses to People, refuses an asset that cannot be converted,
chooses the route and sizes the deposit on it. A caller that has read the network or the transfer
passes it as `network` or `transfer`, and the quote does not read it again. On a network
`@parity/product-sdk-descriptors` does not carry, `network` is how the quote gets it.

The quote holds `target`, `slippageBps`, `route` and `sizing`. `sizing.askedDeposit` is the amount
to ask for, in the asset `routeAsset(route, network)` names. `slippageBps` is between 0 and 9999
here: it is the headroom the sizing asks, and the share a tick lets a pool exchange fill below
its quote.

An asset is refused when Asset Hub has no record of it or when an account holding nothing else
cannot hold it, and with `NoPoolPriceError` when it has no pool with the native. The native has no
record and is not checked: its pool's quote says whether it converts. Any other failure is that
of the step that failed. A target or a `slippageBps` out of range is refused with
`CashConversionInputError` before anything is read.

## Running a conversion

`runFunding` converts the deposit of a quote into its target. It ticks at the caller's pace until
the CASH is on People in a block that is final, and saves the state as it goes.

```ts
const state = freshFundingRunState();

const run = await runFunding(
    {
        chain,
        codecs: await getTypedCodecs(polkadot_individuality),
        quote: quote.value,
        signer,
        maxPsmRefusals: 5,
        maxProgramRejections: 3,
        tickTimeoutMs: 30_000,
        inclusionTimeoutMs: 120_000,
        tickEveryMs: 6_000,
        timeLimitMs: 900_000,
        maxTickGapMs: 30_000,
        now: Date.now,
        save: (current) => store.write(JSON.stringify(encodeRunState(current))),
        signal,
        onStatus: (status) => console.log(status.type),
    },
    state,
);
if (!run.ok) throw run.error;
if (run.value.status === "settled") console.log("the CASH is on People");
```

`quote` is what `quoteFunding` returned or `recordedQuote` read back. The other inputs are a
tick's, which the next section describes, and the run's own. The figures above are examples: the
package defaults none of them. With no `network` or `transfer`, the run reads them before its
first tick.

A run does what a caller of `tickOnce` otherwise does itself:

- **Pace.** One tick every `tickEveryMs`, until a tick answers `settled: true`.
- **Saving.** `save` is called before a submit leaves and after every tick, a failed one too.
  `encodeRunState` writes the state in a form JSON takes and `recordedRunState` reads it back. A
  `save` that throws before a submit stops that submit. One that throws after a tick is reported,
  and the next pass saves again.
- **Failures.** A tick that fails is reported through `onStatus` and tried again. A
  `FundingTrappedError`, a `FundingHeldError` and a `CashConversionInputError` end the run, and so
  does a `FundingShortfallError` once the block the conversion is in is final. A
  `FundingPriceError` is waited out.
- **A time limit.** The run fails with `FundingTimeoutError` when the conversion has taken more
  than `timeLimitMs` of worked time since funds were seen. Worked time is the gaps between ticks,
  each cut to `maxTickGapMs`, so a process that slept does not fail its run on waking. A wait for
  the deposit, or for a pool's price, is not counted and has no limit: a caller with a deadline
  for them stops the run.
- **A stop.** `signal` ends the run between two ticks. A tick under way is finished and saved, and
  sends nothing new.

A stopped run answers `{ status: "stopped" }`, which is not a failure: a submit may still be owed
an answer, and a later run on the saved state goes on from the chain. So does a run after a crash,
and it keeps its worked time.

```ts
const resumed = recordedRunState(JSON.parse(saved));
if (!resumed.ok) throw resumed.error;
const run = await runFunding(input, resumed.value);
```

`onStatus` is told what the run sees:

| `type` | What happened |
| --- | --- |
| `tick` | A tick answered. `outcome` is what it returned |
| `retry` | A tick or one of the first reads failed with `error`, and the next pass tries again |
| `unsaved` | `save` threw `error` after a tick. A run that ends on that tick ends unsaved |

## Converting a deposit

`tickOnce` is one pass of the conversion, for a caller that drives it with a loop of its own in
place of `runFunding`. The caller runs it at its own pace and keeps a `TickState` between passes,
starting from `freshTickState()`.

The tick is for an account that receives one deposit and serves one run, as a provider's deposit
address does. It converts everything the account holds of the route's asset beyond its fees, so
it is not for an account that holds other funds in that asset.

```ts
const codecs = await getTypedCodecs(polkadot_individuality);
const state = freshTickState();

const tick = await tickOnce(
    {
        chain,
        codecs,
        network: network.value,
        route: route.value,
        transfer: transfer.value,
        signer,
        target: cashWanted,
        terms: sizing.value,
        slippageBps: 100n,
        maxPsmRefusals: 5,
        maxProgramRejections: 3,
        tickTimeoutMs: 30_000,
        inclusionTimeoutMs: 120_000,
        now: Date.now,
    },
    state,
);
if (tick.ok && tick.value.step === "done") console.log("the CASH is on People");
```

`signer` is the account's transaction creator. It signs the conversion, and its public key, an
account id of 32 bytes, is the account that holds the deposit and is credited on People.
`getTypedCodecs` is polkadot-api's. Here `slippageBps` is how far below its quote a pool exchange
may fill. The figures above are examples: the package defaults none of them.

A tick reads the deposit on Asset Hub and the CASH on People, and does at most one thing. Its
`step` says which:

| `step` | What the tick found or did |
| --- | --- |
| `await-deposit` | The deposit does not yet cover what the conversion needs. Nothing was submitted |
| `convert` | It submitted the route's one transaction, which a block included and the chain accepted |
| `await-arrival` | The program is in a block and the CASH is not on People yet |
| `done` | People holds the target |

Before it submits, a tick prices the program and runs it on both chains without submitting it. It
does not submit one that a chain would reject, that would trap assets or that would land short.

`tickOnce` changes `state` in place, also when it fails, so the caller saves `state` after every
tick whatever the tick returned. A run resumed from a saved state continues from what the chains
show: a submit whose answer was lost is settled from the chain on a later tick. `onBeforeSubmit`
runs right before the broadcast, which is the moment to save a state that a crash must not lose.
The sizing's figures and the state hold bigints, which JSON refuses. `encodeSizing` and
`encodeTickState` write them as `encodeRoute` writes a route, and `recordedSizing` and
`recordedTickState` read them back, in that form or as they were. A reader refuses a record that
misses a field or holds another kind of value in one, rather than fill it in: the state is what
tells a resumed run of a submit whose answer is still owed.

```ts
const saved = JSON.stringify(encodeTickState(state));

// Later, before the next tick.
const resumed = recordedTickState(JSON.parse(saved));
if (!resumed.ok) throw resumed.error;
```

Keep calling after a `done` until a tick answers `settled: true`. Until then the chain can still
replace the block the program is in, and a later tick then takes the `done` back and sends the
program again.

A tick that fails is retried by calling `tickOnce` again. Three errors end the run instead:
`FundingShortfallError`, `FundingTrappedError` and `FundingHeldError`. A
`CashConversionInputError` fails the same way until the input changes. The Errors section
describes each.

`tickTimeoutMs` bounds each chain read. `inclusionTimeoutMs` bounds the wait for a block to
include the submit; past it the tick fails, and a later tick reads from the chain what became of
the submit. The submit goes through `submitAndWatch` of `@parity/product-sdk-tx`: when it fails
for anything but a rejection in a block, the tick's error carries that package's error as its
`cause`.

A tick never ends a run for the time it has taken. `state.fundsSeenAt` is when a tick first saw
the deposit, and the caller ends a conversion that has not credited People within a bound of its
own. That bound is also what ends one case the tick reads wrong: a submit whose answer was lost
and whose program the chain rejected, on a deposit that the rejection's fee left short of what the
conversion needs. The tick reads it as landed and answers `await-arrival` from then on, also once
the account is topped up.

## Reads answer from the best block

`readAssetFacts`, `priceNativeFeeIn`, the two pool quotes, `readDeposit`, `chooseRoute`,
`readRedeemCapacity`, `mintingOpen` and the two balance reads on People take `{ at }` as their
last argument, as papi does: `"finalized"` or a block hash reads another block.

## Errors

The functions that read a chain, a descriptor or a saved record return a `Result` from
`@parity/result`: check `ok`, then take `value` or `error`. The pure helpers return plain values,
and throw on input they cannot read, such as an asset id that is not a whole number.

| Error | When |
| --- | --- |
| `StackDescriptorError` | `conversionNetwork`: no known stack has the connected Asset Hub, the descriptor is of another Asset Hub, or the stack does not have exactly one Asset Hub chain and one People chain with parachain ids, a single payment asset in Asset Hub's pallet-assets, and Coinage on People |
| `NoCashTransferError` | `chooseCashTransfer`: the runtimes trust neither a teleport nor a reserve transfer of CASH |
| `NoPoolPriceError` | `quoteExactOut`, `priceNativeFeeIn`, a fee estimator pricing a fee in an asset, `sizeFunding`, `quoteDepositValue`, `quoteFunding` and a tick: the pair has no pool, or its pool holds too little for the amount |
| `DepositBelowFeesError` | A fee estimator: the deposit does not cover what the program keeps back for its own fees |
| `TargetBelowFeesError` | `sizeFunding`: the target does not cover what its program keeps back for its own fees. Its `cause` is the estimator's `DepositBelowFeesError` |
| `ProgramRejectedError` | A dry run: Asset Hub rejects the call. Its `dispatchError` is the chain's own |
| `CashConversionInputError` | `sizeFunding`, `quoteDepositValue`, `quoteFunding`, `runFunding` and a tick: an amount, a count or a time out of range, terms that are not the route's, or a signer whose public key is not an account id. The same input fails the same way |
| `FundingPriceError` | A tick: the deposit covers what the conversion needs, but the pool's quote for it is under the target. Nothing was submitted, and a later tick converts once the price covers the target |
| `FundingHeldError` | A tick, ending the run with the deposit still on the account. Its `kind` says why. `unavailable`: the PSM refused the mint `maxPsmRefusals` times over the run. `will-not-serve`: the PSM refused the swap as quoted. `rejected`: the chain rejected the program `maxProgramRejections` times in a row with the same answer, each costing its dispatch fee |
| `FundingShortfallError` | A tick, ending the run: the CASH arrived on People and left the account short of the target, because People's fee took more than was sent along for it. `arrived` and `needed` are the two figures |
| `FundingTrappedError` | A tick, ending the run: the program left the CASH in People's trap. `amount` is what the trap holds, which a claim must name exactly, `key` is the trap's key and `claimerHex` the account's public key |
| `FundingTimeoutError` | `runFunding`, ending the run: the conversion took more worked time than `timeLimitMs` once funds were seen. `workedMs` and `limitMs` are the two figures, and `step` is where the last tick stood, or `null` when it failed, with that failure as the `cause`. A submit may still be owed an answer, which a later run on the same state settles |
| `CashConversionError` | Any other failure: a chain read that did not answer, kept as its `cause`, a People that names no network, a saved record its reader refuses, or a program a dry run refuses. The base class of the twelve above |

All thirteen pass `isSdkError` from `@parity/product-sdk-errors`.
