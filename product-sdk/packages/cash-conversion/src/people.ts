// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Balances on People, where pallet-coinage and the CASH underlying live. People's pallet-assets
 * keys assets by XCM location, so CASH is read under its Asset Hub reserve location. A chain
 * client keys People as `individuality`.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import type { Location, ReadOptions } from "./asset.js";
import { CashConversionError } from "./errors.js";

/**
 * The balance reads the package makes on People. A typed API generated from People's metadata
 * satisfies it; `chains.typecheck.ts` checks the descriptor in this repository does.
 */
export interface PeopleBalanceReads {
    query: {
        System: {
            Account: {
                getValue(who: string, options?: ReadOptions): Promise<{ data: { free: bigint } }>;
            };
        };
        Assets: {
            Account: {
                getValue(
                    id: Location,
                    who: string,
                    options?: ReadOptions,
                ): Promise<{ balance: bigint } | undefined>;
            };
        };
    };
}

/** The free native balance of `who` on People. */
export async function peopleNativeBalance(
    chain: { individuality: PeopleBalanceReads },
    who: string,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const account = await chain.individuality.query.System.Account.getValue(who, { at });
        return ok(account.data.free);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/** What `who` holds of the pallet-assets asset at `asset` on People, `0n` when nothing. */
export async function peopleAssetBalance(
    chain: { individuality: PeopleBalanceReads },
    asset: Location,
    who: string,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const holding = await chain.individuality.query.Assets.Account.getValue(asset, who, {
            at,
        });
        return ok(holding?.balance ?? 0n);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}
