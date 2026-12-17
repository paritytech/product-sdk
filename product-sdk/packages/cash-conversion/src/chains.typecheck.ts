// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The chain interfaces the reads take are a subset of what the generated descriptors expose, the
// package's own `Location` is the same type as the generated one, and the `Descriptor` of
// `@parity/trinity-stack` has what `conversionNetwork` reads. This file is type-checked and never
// run: each line below fails `tsc` when a regenerated descriptor no longer has an entry a read
// uses, types it differently, or spells a location differently, or when a stack descriptor loses
// a field `conversionNetwork` reads. Vitest skips it, since it is not a test file, and the build
// never imports it.
//
// The negative control at the end keeps the guard honest. The descriptor types collapse to `any`
// when they do not fully resolve, which they do not under NodeNext module resolution, and then
// every check here passes whatever the contract says. Asset Hub keys pallet-assets by u32 and
// People by location, so Asset Hub's typed API must not pass as People's; when it does,
// `@ts-expect-error` reports as unused and the typecheck fails.
import type { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import type { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import type { polkadot_asset_hub } from "@parity/product-sdk-descriptors/polkadot-asset-hub";
import type { Descriptor } from "@parity/trinity-stack";
import type { TypedApi } from "polkadot-api";
import type { AssetHubAssetReads, AssetHubFeeQuotes, Location } from "./asset.js";
import type { PeopleBalanceReads } from "./people.js";
import type { PsmReads } from "./route.js";
import type { StackDescriptor } from "./stack.js";

type AssetHubApi = AssetHubAssetReads & AssetHubFeeQuotes;
type PaseoAssetHub = TypedApi<typeof paseo_asset_hub>;

function assetHub(_api: AssetHubApi): void {}
function psm(_api: PsmReads): void {}
function people(_api: PeopleBalanceReads): void {}

assetHub({} as PaseoAssetHub);
assetHub({} as TypedApi<typeof polkadot_asset_hub>);
psm({} as PaseoAssetHub);
psm({} as TypedApi<typeof polkadot_asset_hub>);
people({} as TypedApi<typeof paseo_individuality>);

// Assignments in both directions: `Location` is the generated type, not a subtype of it.
type GeneratedLocation = Parameters<
    PaseoAssetHub["query"]["ForeignAssets"]["Asset"]["getValue"]
>[0];
export const toGenerated: GeneratedLocation = {} as Location;
export const fromGenerated: Location = {} as GeneratedLocation;

// A descriptor read with `@parity/trinity-stack` passes as the one `conversionNetwork` reads. The
// second line is this check's own negative control: a descriptor without its chains must not.
export const fromTrinityStack: StackDescriptor = {} as Descriptor;
// @ts-expect-error a stack descriptor names its chains
export const withoutChains: StackDescriptor = {} as Omit<Descriptor, "chains">;

// @ts-expect-error Asset Hub keys pallet-assets by u32, People by location
people({} as PaseoAssetHub);
