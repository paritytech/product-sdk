// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Route selection: the conversion tier a deposit takes. The PSM (deliver an external it approves,
 * mint 1:1 minus the fee) is preferred; the AssetConversion pool is the fallback, fed with the
 * native it swaps once, fed with any other asset it swaps twice; the direct tier moves the
 * underlying itself with no conversion. The route is chosen once at quote time and the caller
 * saves it. The conversion consumes the saved route and never decides one, so a run resumed from
 * saved state cannot take a different tier than the one that was quoted, against an asset that
 * has already arrived.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import { type Location, NATIVE, type ReadOptions, isNative, sameLocation } from "./asset.js";
import { CashConversionError } from "./errors.js";
import type { ConversionNetwork } from "./stack.js";

/**
 * Headroom demanded above the amount before the PSM tier is chosen, in basis points, when the
 * query gives none. A margin on the amount, not on the ceiling: the amount is what moves between
 * quote and execution. The pipeline converts everything the account holds and a deposit can come
 * in above what was asked, so the swap actually submitted can exceed the figure checked here by
 * roughly this much.
 */
const ROUTE_MARGIN_BPS = 1_000n;
/**
 * The margin's floor on a mint when the query gives none, in whole CASH, so the tier is never
 * chosen when the PSM is within a hair of full however small the amount.
 */
const MINT_MARGIN_FLOOR_CASH = 1n;
/**
 * The margin's floor on a redeem when the query gives none, in whole CASH. On a redeem the amount
 * is fixed by the payment and does not grow; what moves between the decision and the redeem is
 * other users' redeems draining `PsmDebt`, which is independent of our amount, so the cushion is
 * absolute.
 */
const REDEEM_MARGIN_FLOOR_CASH = 20n;

/**
 * The PSM tier: `external` is delivered and minted against, a unit of it for a unit of CASH, at
 * the Permill `feeRate`.
 */
export type PsmRoute = {
    readonly tier: "psm";
    readonly external: Location;
    readonly feeRate: number;
};
/** The pool tier: fed with `external` it swaps twice, through the native; fed with the native, once. */
export type PoolRoute = { readonly tier: "pool"; readonly external?: Location };
/** The pool tier fed with an asset other than the native. */
export type AssetPoolRoute = { readonly tier: "pool"; readonly external: Location };
/** The direct tier: the underlying deposited as it is and sent to People with no conversion. */
export type DirectRoute = { readonly tier: "direct" };

/**
 * The recorded decision, frozen once made. `feeRate` is the Permill the chain charged at quote
 * time; it is kept so the eventual call's `max_fee` is the rate that was quoted, and a
 * governance change in between fails the call instead of costing more.
 */
export type ConversionRoute = PsmRoute | PoolRoute | DirectRoute;

/** Whether the route is the pool tier fed with an asset other than the native. */
export const isAssetPoolRoute = (route: ConversionRoute): route is AssetPoolRoute =>
    route.tier === "pool" && route.external !== undefined;

/** The route's asset on Asset Hub: the one deposited for a mint, the one paid out for a redeem. */
export function routeAsset(route: ConversionRoute, network: ConversionNetwork): Location {
    if (route.tier === "direct") return network.cash.location;
    return route.external ?? NATIVE;
}

/**
 * What is asked of the PSM. `internalAmount` is in the internal asset's base units for both
 * directions: the CASH a mint must produce, or the CASH a redeem burns. The chain's `max_debt`,
 * `min_swap_amount` and `PsmDebt` are all internal units.
 */
export interface RouteQuery {
    direction: "mint" | "redeem";
    internalAmount: bigint;
    /**
     * The asset on Asset Hub: the one deposited for a mint, the one paid out for a redeem. The
     * native takes the pool and the underlying the direct tier, neither with a PSM read; anything
     * else takes the PSM when it is approved and can serve, the pool fed with that asset otherwise.
     */
    asset: Location;
    /**
     * Internal units the caller's own in-flight PSM-tier redeems have yet to take, removed from
     * the capacity before a redeem is judged: the chain does not know of them until each one's XCM
     * lands, but they will drain the same debt. Unused in the mint direction.
     */
    reserved?: bigint;
    /**
     * The room the PSM must have above the amount before its tier is chosen, in basis points of
     * the amount. Left out, it is 1,000: ten percent. A smaller margin lets the PSM be chosen
     * with less room to spare, and when that room is gone by the time the swap is submitted the
     * chain refuses it.
     */
    marginBps?: bigint;
    /**
     * The least that room may be, in the internal asset's base units. Left out, it is one whole
     * CASH on a mint and twenty on a redeem.
     */
    marginFloor?: bigint;
}

type PsmInstance = { max_debt: bigint; min_swap_amount: bigint; internal_decimals: number };
type PsmApproval = {
    status: { type: "AllEnabled" | "MintingDisabled" | "AllDisabled" };
    decimals: number;
};
type Entry<V> = { value: V };

/**
 * The PSM storage a route decision reads, keyed by the internal and external assets' locations.
 * A typed Asset Hub API satisfies it; `chains.typecheck.ts` checks the descriptors do.
 */
export interface PsmReads {
    query: {
        Psm: {
            Psm: {
                getValue(
                    internal: Location,
                    options?: ReadOptions,
                ): Promise<PsmInstance | undefined>;
            };
            ExternalAssets: {
                getValue(
                    internal: Location,
                    external: Location,
                    options?: ReadOptions,
                ): Promise<PsmApproval | undefined>;
            };
            AssetCeilingWeight: {
                getValue(
                    internal: Location,
                    external: Location,
                    options?: ReadOptions,
                ): Promise<number>;
                getEntries(internal: Location, options?: ReadOptions): Promise<Entry<number>[]>;
            };
            PsmDebt: {
                getValue(
                    internal: Location,
                    external: Location,
                    options?: ReadOptions,
                ): Promise<bigint>;
                getEntries(internal: Location, options?: ReadOptions): Promise<Entry<bigint>[]>;
            };
            MintingFee: {
                getValue(
                    internal: Location,
                    external: Location,
                    options?: ReadOptions,
                ): Promise<number>;
            };
            RedemptionFee: {
                getValue(
                    internal: Location,
                    external: Location,
                    options?: ReadOptions,
                ): Promise<number>;
            };
        };
    };
}

const POOL: ConversionRoute = Object.freeze({ tier: "pool" });
const DIRECT: ConversionRoute = Object.freeze({ tier: "direct" });

/** The amount plus the margin the tier must clear: `bps` of it, never less than `floor`. */
export function withMargin(internalAmount: bigint, bps: bigint, floor: bigint): bigint {
    const margin = (internalAmount * bps) / 10_000n;
    return internalAmount + (margin > floor ? margin : floor);
}

/** `cash` whole CASH in the underlying's base units. */
export const wholeCash = (cash: bigint, decimals: number): bigint => cash * 10n ** BigInt(decimals);

/**
 * Internal units a redeem against this external may still take back: the pair's own debt, since
 * only debt minted through the pair can be redeemed through it.
 */
export async function readRedeemCapacity(
    chain: { assetHub: PsmReads },
    network: ConversionNetwork,
    external: Location,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const psm = chain.assetHub.query.Psm;
        return ok(await psm.PsmDebt.getValue(network.cash.location, external, { at }));
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/**
 * Whether the pair still mints. Only a mint adds to the debt a redeem draws on, so a redeem short
 * of room has something to wait for only while this holds.
 */
export async function mintingOpen(
    chain: { assetHub: PsmReads },
    network: ConversionNetwork,
    external: Location,
    { at = "best" }: ReadOptions = {},
): Promise<Result<boolean, CashConversionError>> {
    try {
        const approval = await chain.assetHub.query.Psm.ExternalAssets.getValue(
            network.cash.location,
            external,
            { at },
        );
        return ok(approval?.status.type === "AllEnabled");
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/**
 * Internal units a mint against this external may still add: the smaller of the instance's
 * aggregate headroom and the external's own. The per-external ceiling is a normalised share,
 * `(weight / Σ weight over the instance's externals) × max_debt`, so a zero weight or a zero
 * total is a zero ceiling, and adding an external shrinks every other's.
 */
export function mintHeadroom(input: {
    maxDebt: bigint;
    weight: bigint;
    totalWeight: bigint;
    debt: bigint;
    totalDebt: bigint;
}): bigint {
    const ceiling =
        input.totalWeight === 0n ? 0n : (input.maxDebt * input.weight) / input.totalWeight;
    const aggregate = input.maxDebt - input.totalDebt;
    const own = ceiling - input.debt;
    const headroom = aggregate < own ? aggregate : own;
    return headroom < 0n ? 0n : headroom;
}

/**
 * The PSM route for this external when the four checks of the routing rule pass against the live
 * PSM, null when any fails, when the pair's decimals differ, or when the fee it charges is the
 * whole amount.
 */
async function eligiblePsmRoute(
    api: PsmReads,
    network: ConversionNetwork,
    query: RouteQuery,
    options: ReadOptions,
): Promise<PsmRoute | null> {
    const internal = network.cash.location;
    const external = query.asset;
    const psm = api.query.Psm;
    const [instance, approval] = await Promise.all([
        psm.Psm.getValue(internal, options),
        psm.ExternalAssets.getValue(internal, external, options),
    ]);
    // 1. An instance exists for the internal asset and the external is approved on it.
    if (instance === undefined || approval === undefined) return null;
    // A swap is sized a unit of the external for a unit of the internal, which holds only for a
    // pair of the same decimals.
    if (approval.decimals !== instance.internal_decimals) return null;
    // 2. The circuit breaker: minting needs the pair fully open, redemption survives a minting
    //    halt.
    const status = approval.status.type;
    const open = query.direction === "mint" ? status === "AllEnabled" : status !== "AllDisabled";
    if (!open) return null;

    // The fee is a ValueQuery: an absent entry decodes to the pallet default, so the value read
    // is always the one the call will be charged.
    const fee = query.direction === "mint" ? psm.MintingFee : psm.RedemptionFee;
    const [weight, weights, debt, debts, feeRate] = await Promise.all([
        psm.AssetCeilingWeight.getValue(internal, external, options),
        psm.AssetCeilingWeight.getEntries(internal, options),
        psm.PsmDebt.getValue(internal, external, options),
        psm.PsmDebt.getEntries(internal, options),
        fee.getValue(internal, external, options),
    ]);
    // A fee of the whole amount pays nothing out, so no gross reaches a net through it.
    if (feeRate >= 1e6) return null;
    // 3. Headroom for the amount plus the margin: what a mint may still add, or what a redeem may
    //    still take back once the caller's own in-flight redeems have taken theirs.
    const reserved = query.reserved ?? 0n;
    const capacity =
        query.direction === "mint"
            ? mintHeadroom({
                  maxDebt: instance.max_debt,
                  weight: BigInt(weight),
                  totalWeight: weights.reduce((sum, entry) => sum + BigInt(entry.value), 0n),
                  debt,
                  totalDebt: debts.reduce((sum, entry) => sum + entry.value, 0n),
              })
            : debt < reserved
              ? 0n
              : debt - reserved;
    const floorCash =
        query.direction === "mint" ? MINT_MARGIN_FLOOR_CASH : REDEEM_MARGIN_FLOOR_CASH;
    const floor = query.marginFloor ?? wholeCash(floorCash, instance.internal_decimals);
    const bps = query.marginBps ?? ROUTE_MARGIN_BPS;
    if (capacity < withMargin(query.internalAmount, bps, floor)) return null;
    // 4. Not below the instance's minimum swap.
    if (query.internalAmount < instance.min_swap_amount) return null;
    return { tier: "psm", external, feeRate };
}

/**
 * The route the asset takes, decided once at quote time. The native takes the pool and the
 * underlying the direct tier, with no chain read; any other asset takes the PSM when it can serve
 * and the pool fed with that asset otherwise. That fallback is not checked: a pool route comes
 * back for an asset that has no pool or does not exist, so `canConvert` is the check to pass
 * first. The PSM is read at the best block unless told otherwise: the margin absorbs what a block
 * or two of reorg can change in its debt.
 */
export async function chooseRoute(
    chain: { assetHub: PsmReads },
    network: ConversionNetwork,
    query: RouteQuery,
    { at = "best" }: ReadOptions = {},
): Promise<Result<ConversionRoute, CashConversionError>> {
    if (isNative(query.asset)) return ok(POOL);
    if (sameLocation(query.asset, network.cash.location)) return ok(DIRECT);
    try {
        const psm = await eligiblePsmRoute(chain.assetHub, network, query, { at });
        return ok(psm ?? { tier: "pool", external: query.asset });
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

const JUNCTIONS = new Set(["Here", "X1", "X2", "X3", "X4", "X5", "X6", "X7", "X8"]);

/** The enum variants of a location that hold a bigint, each with where it sits in the variant. */
const BIGINT_FIELDS = new Map<string, (value: unknown) => unknown>([
    ["GeneralIndex", (value) => value],
    ["AccountIndex64", (value) => (value as { index?: unknown } | null)?.index],
    ["Ethereum", (value) => (value as { chain_id?: unknown } | null)?.chain_id],
    ["ByFork", (value) => (value as { block_number?: unknown } | null)?.block_number],
]);

/** Whether every field under `value` that a location types as a bigint holds one. */
function bigintsHold(value: unknown): boolean {
    if (typeof value !== "object" || value === null) return true;
    if (Array.isArray(value)) return value.every(bigintsHold);
    const { type, value: inner } = value as { type?: unknown; value?: unknown };
    const field = typeof type === "string" ? BIGINT_FIELDS.get(type) : undefined;
    if (field !== undefined && typeof field(inner) !== "bigint") return false;
    return Object.values(value).every(bigintsHold);
}

/**
 * Whether a saved value has a location's shape: a `parents` byte and an interior that names one
 * of the nine junction arities, with junctions when it has any and a bigint wherever a junction
 * holds one. The rest of a junction is not checked; the chain's codec refuses a malformed one
 * when the route is used.
 */
function isLocation(value: unknown): value is Location {
    if (typeof value !== "object" || value === null) return false;
    const { parents, interior } = value as { parents?: unknown; interior?: unknown };
    if (typeof parents !== "number" || !Number.isInteger(parents) || parents < 0 || parents > 255) {
        return false;
    }
    if (typeof interior !== "object" || interior === null) return false;
    const { type, value: junctions } = interior as { type?: unknown; value?: unknown };
    if (typeof type !== "string" || !JUNCTIONS.has(type)) return false;
    return type === "Here" || (junctions != null && bigintsHold(junctions));
}

/**
 * A route in the form `encodeRoute` writes, which `JSON.stringify` takes: the route's own fields,
 * with each bigint of its location as `{ "$bigint": "<digits>" }`.
 */
export type SavedRoute = {
    readonly tier: ConversionRoute["tier"];
    readonly external?: unknown;
    readonly feeRate?: number;
};

/** `value` as JSON takes it: each bigint as `{ "$bigint": "<digits>" }`. */
export function plain(value: unknown): unknown {
    if (typeof value === "bigint") return { $bigint: value.toString() };
    if (Array.isArray(value)) return value.map(plain);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, plain(part)]));
}

/** `plain` undone: each `{ "$bigint": "<digits>" }` is the bigint it stands for again. */
export function revived(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(revived);
    if (typeof value !== "object" || value === null) return value;
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0][0] === "$bigint") {
        const digits: unknown = entries[0][1];
        if (typeof digits === "string" && /^\d+$/.test(digits)) return BigInt(digits);
    }
    return Object.fromEntries(entries.map(([key, part]) => [key, revived(part)]));
}

/**
 * The route as JSON takes it, for a caller that saves it as text: a location holds bigints, which
 * `JSON.stringify` refuses. `recordedRoute` reads the result back.
 */
export function encodeRoute(route: ConversionRoute): SavedRoute {
    return plain(route) as SavedRoute;
}

/** A saved value as a refusal names it: a string as it is, anything else as JSON, bigints included. */
export const shown = (value: unknown): string =>
    typeof value === "string"
        ? value
        : (JSON.stringify(value, (_, field) =>
              typeof field === "bigint" ? field.toString() : field,
          ) ?? String(value));

/**
 * The route a saved record carries, and the only way a resumed run learns its tier: this takes
 * no chain, so a resumed run cannot re-decide. The record is a route as it was chosen or as
 * `encodeRoute` wrote it. Its tier must be one of the three, an external must have a location's
 * shape and not be the native, and a PSM record must carry its Permill fee, since that is the
 * call's `max_fee`, and one short of the whole amount, since a fee of all of it pays nothing out;
 * anything else is refused rather than guessed. A pool record whose external is null, absent or
 * the native is the native pool.
 */
export function recordedRoute(record: unknown): Result<ConversionRoute, CashConversionError> {
    if (typeof record !== "object" || record === null) {
        return err(new CashConversionError("a recorded route must be an object"));
    }
    const {
        tier,
        external: saved,
        feeRate,
    } = record as {
        tier?: unknown;
        external?: unknown;
        feeRate?: unknown;
    };
    const external = revived(saved);
    if (tier === "direct") return ok(DIRECT);
    if (tier === "pool") {
        if (external == null) return ok(POOL);
        if (!isLocation(external)) {
            return err(
                new CashConversionError(
                    `pool route with an external that is not a location: '${shown(saved)}'`,
                ),
            );
        }
        return ok(isNative(external) ? POOL : { tier: "pool", external });
    }
    if (tier !== "psm") {
        return err(new CashConversionError(`unknown conversion tier '${shown(tier)}'`));
    }
    if (!isLocation(external)) {
        return err(
            new CashConversionError(
                `psm route without an external asset location: '${shown(saved)}'`,
            ),
        );
    }
    if (isNative(external)) {
        return err(new CashConversionError("psm route with the native as its external"));
    }
    if (
        typeof feeRate !== "number" ||
        !Number.isInteger(feeRate) ||
        feeRate < 0 ||
        feeRate >= 1e6
    ) {
        return err(
            new CashConversionError(
                `psm route without a Permill fee rate short of the whole amount: '${shown(feeRate)}'`,
            ),
        );
    }
    return ok({ tier: "psm", external, feeRate });
}
