// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Assets as Asset Hub keys them, by XCM location, and the facts read about one from the chain.
 * Nothing here names a network or an asset: the caller names the asset, and the chain says
 * whether it can be received and converted.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import type { Enum, FixedSizeArray, SizedHex } from "polkadot-api";
import { CashConversionError, NoPoolPriceError } from "./errors.js";
import {
    type ExistentialDepositRead,
    type NativeAccount,
    type SendableNativeOptions,
    sendableNative,
} from "./native-balance.js";

/** A consensus system a junction names: XCM v5's `NetworkId`. */
export type NetworkId = Enum<{
    ByGenesis: SizedHex<32>;
    ByFork: { block_number: bigint; block_hash: SizedHex<32> };
    Polkadot: undefined;
    Kusama: undefined;
    Ethereum: { chain_id: bigint };
    BitcoinCore: undefined;
    BitcoinCash: undefined;
    PolkadotBulletin: undefined;
}>;

type BodyId = Enum<{
    Unit: undefined;
    Moniker: SizedHex<4>;
    Index: number;
    Executive: undefined;
    Technical: undefined;
    Legislative: undefined;
    Judicial: undefined;
    Defense: undefined;
    Administration: undefined;
    Treasury: undefined;
}>;

type BodyPart = Enum<{
    Voice: undefined;
    Members: { count: number };
    Fraction: { nom: number; denom: number };
    AtLeastProportion: { nom: number; denom: number };
    MoreThanProportion: { nom: number; denom: number };
}>;

/** One step of an XCM v5 location. */
export type Junction = Enum<{
    Parachain: number;
    AccountId32: { network?: NetworkId | undefined; id: SizedHex<32> };
    AccountIndex64: { network?: NetworkId | undefined; index: bigint };
    AccountKey20: { network?: NetworkId | undefined; key: SizedHex<20> };
    PalletInstance: number;
    GeneralIndex: bigint;
    GeneralKey: { length: number; data: SizedHex<32> };
    OnlyChild: undefined;
    Plurality: { id: BodyId; part: BodyPart };
    GlobalConsensus: NetworkId;
}>;

/** The steps of an XCM v5 location: none, or one to eight junctions. */
export type Junctions = Enum<{
    Here: undefined;
    X1: Junction;
    X2: FixedSizeArray<2, Junction>;
    X3: FixedSizeArray<3, Junction>;
    X4: FixedSizeArray<4, Junction>;
    X5: FixedSizeArray<5, Junction>;
    X6: FixedSizeArray<6, Junction>;
    X7: FixedSizeArray<7, Junction>;
    X8: FixedSizeArray<8, Junction>;
}>;

/**
 * An XCM v5 location, which every chain here keys assets, pools and fee payment by. Spelled
 * here as every XCM v5 runtime's metadata spells it, so consumers get the type whatever module
 * resolution they compile under; `chains.typecheck.ts` proves it equal to the generated one.
 */
export type Location = { parents: number; interior: Junctions };

/** Which block a read answers from. Left out, or with `at` undefined, it is the best block. */
export type ReadOptions = { at?: string };

/** The index of pallet-assets on Asset Hub, where every Asset Hub runtime places it. */
export const ASSETS_PALLET_INSTANCE = 50;

/** The relay chain's native asset as any parachain keys it: one hop up. */
export const NATIVE: Location = { parents: 1, interior: { type: "Here", value: undefined } };

/** A pallet-assets asset as Asset Hub keys it. */
export function assetHubLocal(assetId: number): Location {
    return {
        parents: 0,
        interior: {
            type: "X2",
            value: [
                { type: "PalletInstance", value: ASSETS_PALLET_INSTANCE },
                { type: "GeneralIndex", value: BigInt(assetId) },
            ],
        },
    };
}

/** An Asset Hub pallet-assets asset as a sibling parachain keys it: through Asset Hub itself. */
export function assetHubLocalFromSibling(assetHubParaId: number, assetId: number): Location {
    return {
        parents: 1,
        interior: {
            type: "X3",
            value: [
                { type: "Parachain", value: assetHubParaId },
                { type: "PalletInstance", value: ASSETS_PALLET_INSTANCE },
                { type: "GeneralIndex", value: BigInt(assetId) },
            ],
        },
    };
}

/** The pallet-assets id of an Asset Hub asset, or `undefined` for any other location. */
export function localAssetId(location: Location): number | undefined {
    if (location.parents !== 0 || location.interior.type !== "X2") return undefined;
    const [pallet, index] = location.interior.value;
    if (pallet.type !== "PalletInstance" || pallet.value !== ASSETS_PALLET_INSTANCE)
        return undefined;
    if (index.type !== "GeneralIndex" || index.value > 0xffff_ffffn) return undefined;
    return Number(index.value);
}

/** Whether `location` is the relay chain's native asset. */
export const isNative = (location: Location): boolean =>
    location.parents === 1 && location.interior.type === "Here";

/**
 * Whether two locations name the same place, junction by junction. A field holding `undefined`
 * counts as absent, and hex strings compare without regard to case, so a location written here
 * matches the same one decoded from chain or read back from storage.
 */
export const sameLocation = (a: Location, b: Location): boolean => sameData(a, b);

function sameData(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a === "string" && typeof b === "string") {
        return a.startsWith("0x") && b.startsWith("0x") && a.toLowerCase() === b.toLowerCase();
    }
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const keys = (record: Record<string, unknown>) =>
        Object.keys(record).filter((key) => record[key] !== undefined);
    const leftKeys = keys(left);
    if (leftKeys.length !== keys(right).length) return false;
    return leftKeys.every((key) => sameData(left[key], right[key]));
}

type AssetDetails = { min_balance: bigint; is_sufficient: boolean };
type AssetMetadata = { symbol: Uint8Array; decimals: number };

/**
 * What the package reads about an asset on Asset Hub. A typed API generated from an Asset Hub's
 * metadata satisfies it; `chains.typecheck.ts` checks the descriptors in this repository do.
 */
export interface AssetHubAssetReads {
    query: {
        Assets: {
            Asset: {
                getValue(id: number, options?: ReadOptions): Promise<AssetDetails | undefined>;
            };
            Metadata: { getValue(id: number, options?: ReadOptions): Promise<AssetMetadata> };
        };
        ForeignAssets: {
            Asset: {
                getValue(id: Location, options?: ReadOptions): Promise<AssetDetails | undefined>;
            };
            Metadata: { getValue(id: Location, options?: ReadOptions): Promise<AssetMetadata> };
        };
        AssetConversion: {
            /** Keyed by the pair, native first; the value is the pool's LP token id. */
            Pools: {
                getValue(
                    id: [Location, Location],
                    options?: ReadOptions,
                ): Promise<number | undefined>;
            };
        };
    };
}

/** What the chain says about an asset that might be deposited. */
export interface AssetFacts {
    symbol: string;
    decimals: number;
    /** The smallest holding the chain keeps; a smaller deposit is lost. */
    minBalance: bigint;
    /** Whether an account holding nothing else may hold it, so an empty account can receive it. */
    sufficient: boolean;
    /**
     * Whether a pool with the native exists, which paying fees in it and converting it need. A
     * pool that exists may hold too little for an amount: only its quote says.
     */
    hasNativePool: boolean;
}

/**
 * Whether the asset can be converted: an empty account can receive it, and a pool prices it.
 * Whether a given amount converts is for the pool's quote to say.
 */
export const canConvert = (facts: AssetFacts): boolean => facts.sufficient && facts.hasNativePool;

/**
 * The facts about `location` on Asset Hub, read from pallet-assets or pallet-foreign-assets as
 * the location decides, and from the pools. The native asset is no pallet asset and is refused.
 */
export async function readAssetFacts(
    chain: { assetHub: AssetHubAssetReads },
    location: Location,
    { at = "best" }: ReadOptions = {},
): Promise<Result<AssetFacts, CashConversionError>> {
    if (isNative(location)) {
        return err(new CashConversionError("the native asset has no pallet-assets facts"));
    }
    try {
        const reads = assetReads(chain.assetHub, location);
        const options = { at };
        const [details, metadata, pool] = await Promise.all([
            reads.asset(options),
            reads.metadata(options),
            chain.assetHub.query.AssetConversion.Pools.getValue([NATIVE, location], options),
        ]);
        if (details === undefined)
            return err(new CashConversionError("Asset Hub has no such asset"));
        return ok({
            symbol: new TextDecoder().decode(metadata.symbol),
            decimals: metadata.decimals,
            minBalance: details.min_balance,
            sufficient: details.is_sufficient,
            hasNativePool: pool !== undefined,
        });
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/**
 * The smallest holding of `location` Asset Hub keeps, read from the pallet the location names.
 * Fails for the native, which has no pallet-assets record, and for an asset the chain lacks.
 */
export async function readMinBalance(
    chain: { assetHub: AssetHubAssetReads },
    location: Location,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    if (isNative(location)) {
        return err(new CashConversionError("the native asset has no pallet-assets facts"));
    }
    try {
        const details = await assetReads(chain.assetHub, location).asset({ at });
        if (details === undefined)
            return err(new CashConversionError("Asset Hub has no such asset"));
        return ok(details.min_balance);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/** The pallet that holds `location`, local assets under their id and the rest under the location. */
function assetReads(api: AssetHubAssetReads, location: Location) {
    const id = localAssetId(location);
    if (id === undefined) {
        return {
            asset: (options: ReadOptions) =>
                api.query.ForeignAssets.Asset.getValue(location, options),
            metadata: (options: ReadOptions) =>
                api.query.ForeignAssets.Metadata.getValue(location, options),
        };
    }
    return {
        asset: (options: ReadOptions) => api.query.Assets.Asset.getValue(id, options),
        metadata: (options: ReadOptions) => api.query.Assets.Metadata.getValue(id, options),
    };
}

type AssetHolding = { balance: bigint };

/**
 * The balances a deposit is read from on Asset Hub, and the existential deposit the native one is
 * counted with. A typed Asset Hub API satisfies it;
 * `chains.typecheck.ts` checks the descriptors in this repository do.
 */
export interface AssetHubDepositReads extends ExistentialDepositRead {
    query: {
        System: {
            Account: { getValue(who: string, options?: ReadOptions): Promise<NativeAccount> };
        };
        Assets: {
            Account: {
                getValue(
                    id: number,
                    who: string,
                    options?: ReadOptions,
                ): Promise<AssetHolding | undefined>;
            };
        };
        ForeignAssets: {
            Account: {
                getValue(
                    id: Location,
                    who: string,
                    options?: ReadOptions,
                ): Promise<AssetHolding | undefined>;
            };
        };
    };
}

/**
 * What `who` holds of the asset at `location` on Asset Hub. For the native that is what it can
 * send: the free balance less the larger of what a freeze and the existential deposit hold back.
 * For any other asset it is the holding in the pallet the location names. All of it reads as the
 * deposit, so `who` is an account that holds nothing of the asset but what it was sent to convert.
 * `0n` when nothing, which is also what an asset the chain does not have reads as. The best block
 * answers unless another is named, and a caller deciding that a deposit has arrived names the
 * finalized one.
 */
export async function readDeposit(
    chain: { assetHub: AssetHubDepositReads },
    location: Location,
    who: string,
    { at = "best", keepAlive }: ReadOptions & SendableNativeOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const { query, constants } = chain.assetHub;
        if (isNative(location)) {
            const [account, existentialDeposit] = await Promise.all([
                query.System.Account.getValue(who, { at }),
                constants.Balances.ExistentialDeposit(),
            ]);
            return ok(sendableNative(account, existentialDeposit, { keepAlive }));
        }
        const id = localAssetId(location);
        const holding =
            id === undefined
                ? await query.ForeignAssets.Account.getValue(location, who, { at })
                : await query.Assets.Account.getValue(id, who, { at });
        return ok(holding?.balance ?? 0n);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

type PoolQuote = (
    give: Location,
    get: Location,
    amount: bigint,
    includeFee: boolean,
    options?: ReadOptions,
) => Promise<bigint | undefined>;

/** The pool quote that fees are priced with, as an Asset Hub typed API exposes it. */
export interface AssetHubFeeQuotes {
    apis: { AssetConversionApi: { quote_price_tokens_for_exact_tokens: PoolQuote } };
}

/** Both pool quotes a conversion is sized with, as an Asset Hub typed API exposes them. */
export interface AssetHubPoolQuotes extends AssetHubFeeQuotes {
    apis: AssetHubFeeQuotes["apis"] & {
        AssetConversionApi: { quote_price_exact_tokens_for_tokens: PoolQuote };
    };
}

/**
 * What `amountIn` of `give` buys of `get` through their pool right now, the pool's fee taken.
 * Null when the chain gives no price, which is an answer about the pool and not a failed read:
 * the amount is zero, the pair has no pool, or the pool is empty. A pool that holds anything
 * prices any amount, one far too large at close to its whole reserve, so a price is no sign that
 * the pool is deep enough for it.
 */
export async function quoteExactIn(
    chain: { assetHub: AssetHubPoolQuotes },
    give: Location,
    get: Location,
    amountIn: bigint,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint | null, CashConversionError>> {
    try {
        const pool = chain.assetHub.apis.AssetConversionApi;
        const quoted = await pool.quote_price_exact_tokens_for_tokens(give, get, amountIn, true, {
            at,
        });
        return ok(quoted ?? null);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/** The `give` that buys exactly `amountOut` of `get`, or undefined when the pool cannot say. */
const exactOut = (
    api: AssetHubFeeQuotes,
    give: Location,
    get: Location,
    amountOut: bigint,
    at: string,
) =>
    api.apis.AssetConversionApi.quote_price_tokens_for_exact_tokens(give, get, amountOut, true, {
        at,
    });

/**
 * The `give` that buys exactly `amountOut` of `get` through their pool right now, the pool's fee
 * included. Fails with `NoPoolPriceError` when the chain gives no price: the pool holds less than
 * the amount, or the pair has no pool.
 */
export async function quoteExactOut(
    chain: { assetHub: AssetHubFeeQuotes },
    give: Location,
    get: Location,
    amountOut: bigint,
    { at = "best" }: ReadOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const quoted = await exactOut(chain.assetHub, give, get, amountOut, at);
        if (quoted === undefined) {
            return err(
                new NoPoolPriceError(
                    "no pool quotes this amount: too little liquidity, or no pool for the pair",
                ),
            );
        }
        return ok(quoted);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

/** Which block a fee quote reads from, and what to call the asset when the pool cannot price it. */
export type FeeQuoteOptions = ReadOptions & { symbol?: string };

/**
 * `feeNative` as ChargeAssetTxPayment takes it in the asset at `location`: the pallet swaps
 * exactly the native fee out of the asset's pool, so the charge is the exact-out quote for it,
 * pool fee included. Fails with `NoPoolPriceError` when the pool cannot price it.
 */
export async function priceNativeFeeIn(
    chain: { assetHub: AssetHubFeeQuotes },
    location: Location,
    feeNative: bigint,
    { symbol = "this asset", at = "best" }: FeeQuoteOptions = {},
): Promise<Result<bigint, CashConversionError>> {
    try {
        const priced = await exactOut(chain.assetHub, location, NATIVE, feeNative, at);
        if (priced === undefined) {
            return err(new NoPoolPriceError(`the pool cannot price the dispatch fee in ${symbol}`));
        }
        return ok(priced);
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}
