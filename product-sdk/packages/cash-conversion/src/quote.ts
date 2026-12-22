// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The quote: what converting one asset into a target of CASH is held to, decided in one call. It
 * chains the reads a caller would chain itself, the network, how CASH crosses to People, whether
 * the asset can be converted, the route and the sizing, and returns the route and the sizing
 * with the target and the slippage they were decided for, as one value to save.
 */
import type { Result } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { type AssetHubAssetReads, type Location, isNative, readAssetFacts } from "./asset.js";
import { type CashTransfer, type UnsafeApiSource, chooseCashTransfer } from "./cash-transfer.js";
import {
    CashConversionError,
    CashConversionInputError,
    NoPoolPriceError,
    attempt,
    okValue,
} from "./errors.js";
import type { PeopleProgramApi } from "./funding-program.js";
import { type ConversionRoute, type PsmReads, chooseRoute } from "./route.js";
import { type FundingSizing, type SizingApi, sizeFunding } from "./sizing.js";
import {
    type ChainSpecSource,
    type ConversionNetwork,
    type PeopleNetworkReads,
    conversionNetwork,
} from "./stack.js";

/** What a quote is given. */
export interface FundingQuoteInput {
    /** The parts of a chain client a quote reads. The client `getChainAPI()` returns has them. */
    chain: {
        assetHub: SizingApi & AssetHubAssetReads & PsmReads;
        individuality: PeopleProgramApi & PeopleNetworkReads;
        raw: { assetHub: ChainSpecSource & UnsafeApiSource; individuality: UnsafeApiSource };
    };
    /** The asset deposited on Asset Hub. */
    asset: Location;
    /** The CASH that must reach the account on People, above zero. */
    target: bigint;
    /**
     * In basis points from 0 to 9999: the headroom the deposit is asked above a pool's quote, as
     * `sizeFunding` takes it, and how far below its quote a pool exchange may fill, as a tick
     * takes it.
     */
    slippageBps: bigint;
    /**
     * The creator dispatch fees are priced for: the account's own, or a fake one of its key type.
     * The fee does not depend on the balance.
     */
    feePayer: CommonSignerTxCreator;
    /** The network, when the caller has it. Otherwise `conversionNetwork` reads it from `chain`. */
    network?: ConversionNetwork;
    /** How CASH crosses to People, when the caller has it. Otherwise `chooseCashTransfer` reads it. */
    transfer?: CashTransfer;
}

/** What converting an asset into a target of CASH is held to, as `quoteFunding` decided it. */
export interface FundingQuote {
    /** The CASH that must reach the account on People. */
    target: bigint;
    /** The share the quote was asked with, which the conversion runs on as well. */
    slippageBps: bigint;
    /** The tier the deposit takes. It names the deposit asset too: `routeAsset` reads it. */
    route: ConversionRoute;
    /** The deposit to ask for, and the terms the conversion is held to. */
    sizing: FundingSizing;
}

/**
 * What converting `asset` into `target` CASH on People is held to: the route the asset takes and
 * the deposit to ask for, with the terms the conversion then runs on. It reads the network and
 * how CASH crosses to People, unless the caller passes them, refuses an asset that cannot be
 * converted, chooses the route and sizes the deposit on it. The native is not checked: it has no
 * asset record, and its pool's quote says whether it converts. The caller saves the quote
 * (`encodeQuote`) and converts on the saved one.
 *
 * Fails with a `CashConversionInputError`, before anything is read, when the target is not above
 * zero or `slippageBps` is not between 0 and 9999. Fails when Asset Hub has no such asset or an
 * account holding nothing else cannot hold it, with `NoPoolPriceError` when the asset has no pool
 * with the native or a pool gives no price for the amount, with `TargetBelowFeesError` when the
 * target does not cover what its program keeps back for its own fees, and when a read or a fee
 * estimate fails.
 */
export function quoteFunding(
    input: FundingQuoteInput,
): Promise<Result<FundingQuote, CashConversionError>> {
    return attempt(async () => {
        const { chain, asset, target, slippageBps, feePayer } = input;
        if (target <= 0n) {
            throw new CashConversionInputError(`a target of ${target} is not above zero`);
        }
        if (slippageBps < 0n || slippageBps >= 10_000n) {
            throw new CashConversionInputError(
                `slippageBps of ${slippageBps} basis points is not between 0 and 9999`,
            );
        }
        const network = input.network ?? okValue(await conversionNetwork(chain));
        const transfer = input.transfer ?? okValue(await chooseCashTransfer(chain, network));
        if (!isNative(asset)) {
            const facts = okValue(await readAssetFacts(chain, asset));
            if (!facts.sufficient) {
                throw new CashConversionError(
                    `${facts.symbol} is not a sufficient asset: an account holding nothing else cannot hold it`,
                );
            }
            if (!facts.hasNativePool) {
                throw new NoPoolPriceError(`${facts.symbol} has no pool with the native`);
            }
        }
        const route = okValue(
            await chooseRoute(chain, network, { direction: "mint", internalAmount: target, asset }),
        );
        const sizing = okValue(
            await sizeFunding({ chain, network, transfer, feePayer, route, target, slippageBps }),
        );
        return { target, slippageBps, route, sizing };
    });
}
