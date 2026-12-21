// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * What the funding pipeline reads off a program a block included: whether it converted the
 * deposit there, and how much CASH it sent to People.
 */
import { type Location, sameLocation } from "./asset.js";
import type { ConversionRoute } from "./route.js";
import type { ConversionNetwork } from "./stack.js";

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

/** A transaction's event as papi decodes it: its pallet, then its name and what it carries. */
type DecodedEvent = { type: string; value: { type: string; value?: unknown } };

/** The pool's exchanges into CASH among an inclusion's events, in the order they ran. */
function exchangesIntoCash(events: readonly unknown[], network: ConversionNetwork) {
    const { pallet, name } = CONVERSION_EVENT.pool;
    return (events as readonly DecodedEvent[])
        .filter((event) => event.type === pallet && event.value.type === name)
        .map((event) => event.value.value as { path?: unknown; amount_out?: unknown })
        .filter((swap) => swapEndsInCash(swap?.path, network));
}

/**
 * Whether an inclusion converted the deposit: the transaction succeeded and its events hold the
 * tier's conversion event. An inclusion is a transaction's outcome in the block that included it:
 * whether its dispatch succeeded, and the events it emitted as papi decodes them.
 */
export function isConverted(
    route: ConversionRoute,
    network: ConversionNetwork,
    inclusion: { ok: boolean; events: readonly unknown[] },
): boolean {
    if (!inclusion.ok) return false;
    if (route.tier === "pool") return exchangesIntoCash(inclusion.events, network).length > 0;
    const expected = CONVERSION_EVENT[route.tier];
    return (
        expected === null ||
        (inclusion.events as readonly DecodedEvent[]).some(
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
    events: readonly unknown[],
): bigint | null {
    if (route.tier !== "pool") return null;
    const amount = exchangesIntoCash(events, network).at(-1)?.amount_out;
    return typeof amount === "bigint" ? amount : null;
}
