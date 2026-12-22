// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The chain interfaces the reads take are a subset of what the generated descriptors expose, a
// chain client passes to every function as it is, the package's own `Location` is the same type
// as the generated one, and the `Descriptor` of `@parity/trinity-stack` has what
// `conversionNetwork` reads. This file is type-checked and never run: each line below fails `tsc`
// when a regenerated descriptor no longer has an entry a read uses, types it differently, or
// spells a location differently, when a function asks a chain client for a key it does not have,
// or when a stack descriptor loses a field `conversionNetwork` reads. Vitest skips it, since it
// is not a test file, and the build never imports it.
//
// The negative control at the end keeps the guard honest. The descriptor types collapse to `any`
// when they do not fully resolve, which they do not under NodeNext module resolution, and then
// every check here passes whatever the contract says. Asset Hub keys pallet-assets by u32 and
// People by location, so Asset Hub's typed API must not pass as People's; when it does,
// `@ts-expect-error` reports as unused and the typecheck fails.
import type { devnet_asset_hub } from "@parity/product-sdk-descriptors/devnet-asset-hub";
import type { devnet_individuality } from "@parity/product-sdk-descriptors/devnet-individuality";
import type { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import type { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import type { polkadot_asset_hub } from "@parity/product-sdk-descriptors/polkadot-asset-hub";
import type { polkadot_individuality } from "@parity/product-sdk-descriptors/polkadot-individuality";
import type { previewnet_asset_hub } from "@parity/product-sdk-descriptors/previewnet-asset-hub";
import type { previewnet_individuality } from "@parity/product-sdk-descriptors/previewnet-individuality";
import type { Descriptor } from "@parity/trinity-stack";
import type { ChainDefinition, PolkadotClient, TypedApi, getTypedCodecs } from "polkadot-api";
import type {
    AssetHubAssetReads,
    AssetHubDepositReads,
    AssetHubPoolQuotes,
    Location,
    priceNativeFeeIn,
    quoteExactIn,
    quoteExactOut,
    readAssetFacts,
    readDeposit,
    readMinBalance,
} from "./asset.js";
import type { chooseCashTransfer } from "./cash-transfer.js";
import type {
    AssetHubProgramApi,
    Call,
    PeopleProgramApi,
    PsmMintArgs,
    dryRunFundingProgram,
    estimateAssetProgramFees,
    estimateDestinationFeeCash,
    estimateDirectProgramFees,
    estimateFundingProgramFees,
    priceDispatchFee,
} from "./funding-program.js";
import type { PeopleBalanceReads, peopleAssetBalance, peopleNativeBalance } from "./people.js";
import type { TickApi, TickPeopleApi, tickOnce } from "./pipeline.js";
import type { buildPsmBatch, dryRunPsmBatch, estimatePsmBatchFees } from "./psm-batch.js";
import type { quoteFunding } from "./quote.js";
import type { PsmReads, chooseRoute, mintingOpen, readRedeemCapacity } from "./route.js";
import type { runFunding } from "./run.js";
import type { quoteDepositValue, sizeFunding } from "./sizing.js";
import type { PeopleNetworkReads, StackDescriptor, conversionNetwork } from "./stack.js";
import type { PeopleCodecs, PeopleTrapReads, findTrap } from "./trap.js";

type AssetHubApi = AssetHubAssetReads & AssetHubDepositReads & AssetHubPoolQuotes;
type PaseoAssetHub = TypedApi<typeof paseo_asset_hub>;
type PaseoPeople = TypedApi<typeof paseo_individuality>;

function assetHub(_api: AssetHubApi): void {}
function psm(_api: PsmReads & AssetHubProgramApi & TickApi): void {}
function people(
    _api: PeopleBalanceReads &
        PeopleNetworkReads &
        PeopleProgramApi &
        PeopleTrapReads &
        TickPeopleApi,
): void {}
function peopleCodecs(_codecs: PeopleCodecs): void {}

assetHub({} as PaseoAssetHub);
assetHub({} as TypedApi<typeof polkadot_asset_hub>);
psm({} as PaseoAssetHub);
psm({} as TypedApi<typeof polkadot_asset_hub>);
people({} as PaseoPeople);
peopleCodecs({} as Awaited<ReturnType<typeof getTypedCodecs<typeof paseo_individuality>>>);

// A chain client as `getChainAPI()` returns one: the typed APIs under `assetHub` and
// `individuality`, and the papi clients under `raw`. The host picks the environment, so the
// client of each one must pass to every function. The last line is this check's own negative
// control: a client that keys People as `people` must not pass.
type ClientOf<AssetHub extends ChainDefinition, People extends ChainDefinition> = {
    assetHub: TypedApi<AssetHub>;
    individuality: TypedApi<People>;
    raw: { assetHub: PolkadotClient; individuality: PolkadotClient };
};
type PaseoClient = ClientOf<typeof paseo_asset_hub, typeof paseo_individuality>;
type EveryChain = Parameters<typeof conversionNetwork>[0] &
    Parameters<typeof readAssetFacts>[0] &
    Parameters<typeof priceNativeFeeIn>[0] &
    Parameters<typeof peopleNativeBalance>[0] &
    Parameters<typeof peopleAssetBalance>[0] &
    Parameters<typeof chooseCashTransfer>[0] &
    Parameters<typeof chooseRoute>[0] &
    Parameters<typeof mintingOpen>[0] &
    Parameters<typeof readRedeemCapacity>[0] &
    Parameters<typeof readMinBalance>[0] &
    Parameters<typeof readDeposit>[0] &
    Parameters<typeof quoteExactIn>[0] &
    Parameters<typeof quoteExactOut>[0] &
    Parameters<typeof priceDispatchFee>[0] &
    Parameters<typeof buildPsmBatch>[0] &
    Parameters<typeof dryRunFundingProgram>[0]["chain"] &
    Parameters<typeof dryRunPsmBatch>[0]["chain"] &
    Parameters<typeof estimateFundingProgramFees>[0]["chain"] &
    Parameters<typeof estimateAssetProgramFees>[0]["chain"] &
    Parameters<typeof estimateDirectProgramFees>[0]["chain"] &
    Parameters<typeof estimatePsmBatchFees>[0]["chain"] &
    Parameters<typeof estimateDestinationFeeCash>[0]["chain"] &
    Parameters<typeof sizeFunding>[0]["chain"] &
    Parameters<typeof quoteDepositValue>[0]["chain"] &
    Parameters<typeof quoteFunding>[0]["chain"] &
    Parameters<typeof tickOnce>[0]["chain"] &
    Parameters<typeof runFunding>[0]["chain"] &
    Parameters<typeof findTrap>[0]["chain"];

function chainClient(_chain: EveryChain): void {}

chainClient({} as PaseoClient);
chainClient({} as ClientOf<typeof polkadot_asset_hub, typeof polkadot_individuality>);
chainClient({} as ClientOf<typeof previewnet_asset_hub, typeof previewnet_individuality>);
chainClient({} as ClientOf<typeof devnet_asset_hub, typeof devnet_individuality>);
// @ts-expect-error a chain client keys People as `individuality`
chainClient({} as Omit<PaseoClient, "individuality"> & { people: PaseoClient["individuality"] });

// Assignments in both directions: `Location` is the generated type, not a subtype of it.
type GeneratedLocation = Parameters<
    PaseoAssetHub["query"]["ForeignAssets"]["Asset"]["getValue"]
>[0];
export const toGenerated: GeneratedLocation = {} as Location;
export const fromGenerated: Location = {} as GeneratedLocation;

// What a consumer hands back to a real typed API must fit it: a decoded call into
// Utility.batch_all, and the mint's arguments into Psm.mint.
export const toBatchCall: Parameters<
    PaseoAssetHub["tx"]["Utility"]["batch_all"]
>[0]["calls"][number] = {} as Call;
export const toMint: Parameters<PaseoAssetHub["tx"]["Psm"]["mint"]>[0] = {} as PsmMintArgs;

// A descriptor read with `@parity/trinity-stack` passes as the one `conversionNetwork` reads. The
// second line is this check's own negative control: a descriptor without its chains must not.
export const fromTrinityStack: StackDescriptor = {} as Descriptor;
// @ts-expect-error a stack descriptor names its chains
export const withoutChains: StackDescriptor = {} as Omit<Descriptor, "chains">;

// @ts-expect-error Asset Hub keys pallet-assets by u32, People by location
people({} as PaseoAssetHub);
