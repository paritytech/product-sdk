// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * What the funding pipeline reads off a submitted program: the first block it is in, whether it
 * converted the deposit there, and how much CASH it sent to People.
 */
import { type Location, sameLocation } from "./asset.js";
import { CashConversionError, asError } from "./errors.js";
import type { Inclusion, TxWatch } from "./funding-program.js";
import type { ConversionRoute } from "./route.js";
import type { ConversionNetwork } from "./stack.js";

/**
 * The outcome of a submit in the first block it is found in, best or finalized, after which the
 * watch is let go. Fails when `timeoutMs` pass first, when the watch fails, and when it ends
 * before any block. The submit may still land after a failure here: its answer was lost, not the
 * transaction.
 */
export function includedInBlock(
    watch: TxWatch,
    timeoutMs: number,
    what: string,
): Promise<Inclusion> {
    return new Promise<Inclusion>((resolve, reject) => {
        let subscription: { unsubscribe(): void } | null = null;
        let settled = false;
        const settle = (outcome: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            // The outcome is given even when letting the watch go throws: the timer is cleared by
            // then, and nothing else would ever settle the promise.
            try {
                subscription?.unsubscribe();
            } finally {
                outcome();
            }
        };
        const timer = setTimeout(
            () =>
                settle(() =>
                    reject(
                        new CashConversionError(
                            `${what} not in a block after ${timeoutMs / 1000}s`,
                        ),
                    ),
                ),
            timeoutMs,
        );
        try {
            subscription = watch.subscribe({
                next: (event) => {
                    if (event.type === "inBestBlock" || event.type === "finalized") {
                        settle(() => resolve(event));
                    }
                },
                error: (error) => settle(() => reject(asError(error))),
                complete: () =>
                    settle(() =>
                        reject(new CashConversionError(`${what} watch ended before any block`)),
                    ),
            });
        } catch (cause) {
            settle(() => reject(asError(cause)));
            return;
        }
        // A watch that settled while subscribing did so before there was a subscription to let go.
        if (settled) subscription.unsubscribe();
    });
}

/**
 * The event a successful transaction of each tier carries once it converted the deposit. A fee
 * paid in an asset other than the native is swapped through the pool as well, so on the PSM tier
 * only the mint counts, and on the pool tier only an exchange that ends in CASH. The direct tier
 * exchanges nothing: its successful send is the conversion.
 */
const CONVERSION_EVENT = {
    psm: { pallet: "Psm", name: "Minted" },
    pool: { pallet: "AssetConversion", name: "SwapCreditExecuted" },
    direct: null,
} satisfies Record<ConversionRoute["tier"], { pallet: string; name: string } | null>;

/**
 * Whether a swap's path, as the pool's event carries it, ends in CASH as Asset Hub keys it. A fee
 * paid in an asset is swapped to the native before the program and the unused part swapped back
 * after it, and neither of those ends in CASH.
 */
function swapEndsInCash(path: unknown, network: ConversionNetwork): boolean {
    const last: unknown = Array.isArray(path) ? path.at(-1) : undefined;
    const location: unknown = Array.isArray(last) ? last[0] : undefined;
    return sameLocation(location as Location, network.cash.location);
}

/** The pool's exchanges into CASH among an inclusion's events, in the order they ran. */
function exchangesIntoCash(events: Inclusion["events"], network: ConversionNetwork) {
    const { pallet, name } = CONVERSION_EVENT.pool;
    return events
        .filter((event) => event.type === pallet && event.value.type === name)
        .map((event) => event.value.value as { path?: unknown; amount_out?: unknown })
        .filter((swap) => swapEndsInCash(swap?.path, network));
}

/**
 * Whether an inclusion converted the deposit: the transaction succeeded and its events hold the
 * tier's conversion event.
 */
export function isConverted(
    route: ConversionRoute,
    network: ConversionNetwork,
    inclusion: Pick<Inclusion, "ok" | "events">,
): boolean {
    if (!inclusion.ok) return false;
    if (route.tier === "pool") return exchangesIntoCash(inclusion.events, network).length > 0;
    const expected = CONVERSION_EVENT[route.tier];
    return (
        expected === null ||
        inclusion.events.some(
            (event) => event.type === expected.pallet && event.value.type === expected.name,
        )
    );
}

/**
 * The CASH an inclusion's events say the program sent to People, earmark included, on the pool
 * tier: what the last exchange into CASH returned, which the program sends whole. Null on the
 * other tiers, whose figure is known before the submit: the PSM's batch withdraws the fixed
 * amount it was built with, whatever its mint paid out, and the direct tier exchanges nothing.
 * Null too when the events do not say.
 */
export function sentAmountOf(
    route: ConversionRoute,
    network: ConversionNetwork,
    events: Inclusion["events"],
): bigint | null {
    if (route.tier !== "pool") return null;
    const amount = exchangesIntoCash(events, network).at(-1)?.amount_out;
    return typeof amount === "bigint" ? amount : null;
}
