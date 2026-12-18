// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Route selection over a scripted PSM: each of the four checks failing on its own, the margin at
// its boundary in both directions and in the underlying's own decimals, every deposit asset's
// route, and a resumed job's route coming from its record rather than the chain.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import { type Location, NATIVE, assetHubLocal, sameLocation } from "./asset.js";
import { CashConversionError } from "./errors.js";
import {
    type ConversionRoute,
    type PsmReads,
    type RouteQuery,
    chooseRoute,
    encodeRoute,
    isAssetPoolRoute,
    mintHeadroom,
    mintingOpen,
    readRedeemCapacity,
    recordedRoute,
    routeAsset,
    withMargin,
    wholeCash,
} from "./route.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1500 },
            { role: "People", genesisHash: "0xb", paraId: 1502 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 50000413 }],
        coinage: { chain: "People", instance: 0 },
    }),
);
const INTERNAL = NETWORK.cash.location;
const USDT = assetHubLocal(1984);
const USDC = assetHubLocal(1337);

const CASH = 1_000_000n; // one CASH at 6 decimals
const POOL: ConversionRoute = { tier: "pool" };
const PSM_AT_DEFAULT_FEE: ConversionRoute = { tier: "psm", external: USDT, feeRate: 5_000 };
const POOL_FED_USDT: ConversionRoute = { tier: "pool", external: USDT };
const POOL_FED_USDC: ConversionRoute = { tier: "pool", external: USDC };
const DIRECT: ConversionRoute = { tier: "direct" };

type Status = "AllEnabled" | "MintingDisabled" | "AllDisabled";
type Approval = { status: { type: Status }; decimals: number } | undefined;

/**
 * The PSM as it stands on Paseo Next today, scaled down: one external at 100%, no debt, the
 * pallet's default fees. Weights and debts list every external of the instance; the first is
 * USDT's, the rest belong to other externals. `approval` is USDT's; USDC has none unless
 * `approvals` grants it one.
 */
interface PsmWorld {
    instance: { max_debt: bigint; min_swap_amount: bigint; internal_decimals: number } | undefined;
    approval: Approval;
    approvals?: Array<[Location, Approval]>;
    weights: number[];
    debts: bigint[];
    mintingFee: number;
    redemptionFee: number;
}

const LIVE: PsmWorld = {
    instance: { max_debt: 100n * CASH, min_swap_amount: CASH, internal_decimals: 6 },
    approval: { status: { type: "AllEnabled" }, decimals: 6 },
    weights: [1_000_000],
    debts: [0n],
    mintingFee: 5_000,
    redemptionFee: 5_000,
};

function scriptedPsm(overrides: Partial<PsmWorld> = {}) {
    const world = { ...LIVE, ...overrides };
    const reads: unknown[][] = [];
    const entriesOf = <T>(values: T[]) => values.map((value) => ({ value }));
    const approvalFor = (external: Location): Approval => {
        const granted = world.approvals?.find(([key]) => sameLocation(key, external));
        if (granted) return granted[1];
        return sameLocation(external, USDT) ? world.approval : undefined;
    };
    // Every read is recorded with its keys and options, so a swapped key or a dropped block
    // option fails the keying test below.
    const api: PsmReads = {
        query: {
            Psm: {
                Psm: {
                    getValue: async (internal, options) => {
                        reads.push(["Psm", internal, options]);
                        return world.instance;
                    },
                },
                ExternalAssets: {
                    getValue: async (internal, external, options) => {
                        reads.push(["ExternalAssets", internal, external, options]);
                        return approvalFor(external);
                    },
                },
                AssetCeilingWeight: {
                    getValue: async (internal, external, options) => {
                        reads.push(["AssetCeilingWeight", internal, external, options]);
                        return world.weights[0] ?? 0;
                    },
                    getEntries: async (internal, options) => {
                        reads.push(["AssetCeilingWeight.entries", internal, options]);
                        return entriesOf(world.weights);
                    },
                },
                PsmDebt: {
                    getValue: async (internal, external, options) => {
                        reads.push(["PsmDebt", internal, external, options]);
                        return world.debts[0] ?? 0n;
                    },
                    getEntries: async (internal, options) => {
                        reads.push(["PsmDebt.entries", internal, options]);
                        return entriesOf(world.debts);
                    },
                },
                MintingFee: {
                    getValue: async (internal, external, options) => {
                        reads.push(["MintingFee", internal, external, options]);
                        return world.mintingFee;
                    },
                },
                RedemptionFee: {
                    getValue: async (internal, external, options) => {
                        reads.push(["RedemptionFee", internal, external, options]);
                        return world.redemptionFee;
                    },
                },
            },
        },
    };
    return { api, reads };
}

const BEST = { at: "best" };

const mint = (internalAmount: bigint, asset = USDT): RouteQuery => ({
    direction: "mint",
    internalAmount,
    asset,
});
const redeem = (internalAmount: bigint): RouteQuery => ({
    direction: "redeem",
    internalAmount,
    asset: USDT,
});
const choose = (api: PsmReads, query: RouteQuery) =>
    chooseRoute({ assetHub: api }, NETWORK, query).then(unwrapOk);

describe("chooseRoute", () => {
    it("keys every PSM read by the network's locations, internal first, at the best block", async () => {
        const { api, reads } = scriptedPsm({ redemptionFee: 7_000 });
        expect(await choose(api, mint(50n * CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        expect(reads).toEqual([
            ["Psm", INTERNAL, BEST],
            ["ExternalAssets", INTERNAL, USDT, BEST],
            ["AssetCeilingWeight", INTERNAL, USDT, BEST],
            ["AssetCeilingWeight.entries", INTERNAL, BEST],
            ["PsmDebt", INTERNAL, USDT, BEST],
            ["PsmDebt.entries", INTERNAL, BEST],
            ["MintingFee", INTERNAL, USDT, BEST],
        ]);
    });

    it("reads the redemption fee, not the minting one, for a redeem", async () => {
        // Enough debt to redeem from.
        const { api, reads } = scriptedPsm({ redemptionFee: 7_000, debts: [70n * CASH] });
        expect(await choose(api, redeem(50n * CASH))).toEqual({
            tier: "psm",
            external: USDT,
            feeRate: 7_000,
        });
        expect(reads.at(-1)).toEqual(["RedemptionFee", INTERNAL, USDT, BEST]);
    });

    it("reads the block it is told to, on every read", async () => {
        const { api, reads } = scriptedPsm();
        await chooseRoute({ assetHub: api }, NETWORK, mint(50n * CASH), { at: "0xabc" });
        expect(reads.map((read) => read.at(-1))).toEqual(Array(7).fill({ at: "0xabc" }));
    });

    it("check 1: no instance, or an external not approved on it, is the pool fed with the asset", async () => {
        expect(await choose(scriptedPsm({ instance: undefined }).api, mint(CASH))).toEqual(
            POOL_FED_USDT,
        );
        expect(await choose(scriptedPsm({ approval: undefined }).api, mint(CASH))).toEqual(
            POOL_FED_USDT,
        );
    });

    it("check 2: the circuit breaker stops minting first and redemption last", async () => {
        const debts = [60n * CASH];
        const halted = scriptedPsm({
            approval: { status: { type: "MintingDisabled" }, decimals: 6 },
            debts,
        }).api;
        expect(await choose(halted, mint(CASH))).toEqual(POOL_FED_USDT);
        expect(await choose(halted, redeem(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        const stopped = scriptedPsm({
            approval: { status: { type: "AllDisabled" }, decimals: 6 },
            debts,
        }).api;
        expect(await choose(stopped, mint(CASH))).toEqual(POOL_FED_USDT);
        expect(await choose(stopped, redeem(CASH))).toEqual(POOL_FED_USDT);
    });

    it("check 3, mint: the external's own headroom must clear the amount plus the margin", async () => {
        // Ceiling 100 CASH at 100%; 50 CASH needs 55 of headroom.
        const clears = scriptedPsm({ debts: [45n * CASH] }).api;
        expect(await choose(clears, mint(50n * CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        const oneShort = scriptedPsm({ debts: [45n * CASH + 1n] }).api;
        expect(await choose(oneShort, mint(50n * CASH))).toEqual(POOL_FED_USDT);
    });

    it("check 3, mint: the ceiling is a normalised share, so a second external halves USDT's", async () => {
        // Two externals at equal weight: USDT's ceiling is 50 CASH, not 100.
        const shared = scriptedPsm({ weights: [1_000_000, 1_000_000], debts: [0n, 0n] }).api;
        expect(await choose(shared, mint(50n * CASH))).toEqual(POOL_FED_USDT);
        expect(await choose(shared, mint(45n * CASH))).toEqual(PSM_AT_DEFAULT_FEE);
    });

    it("check 3, mint: another external's debt eats the aggregate headroom", async () => {
        // USDT's own ceiling is 50 CASH and untouched; the other external already owes 60 of the
        // instance's 100, leaving 40 in aggregate. 36 CASH needs 39.6; 37 needs 40.7.
        const crowded = scriptedPsm({ weights: [500_000, 500_000], debts: [0n, 60n * CASH] }).api;
        expect(await choose(crowded, mint(36n * CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        expect(await choose(crowded, mint(37n * CASH))).toEqual(POOL_FED_USDT);
    });

    it("check 3, mint: a zero weight, or a zero total, is a zero ceiling", async () => {
        expect(
            await choose(scriptedPsm({ weights: [0, 1_000_000], debts: [0n, 0n] }).api, mint(CASH)),
        ).toEqual(POOL_FED_USDT);
        expect(await choose(scriptedPsm({ weights: [0] }).api, mint(CASH))).toEqual(POOL_FED_USDT);
    });

    it("check 3, redeem: only debt minted through the pair can come back out", async () => {
        // 50 CASH needs 70 of debt: the cushion, since 10% of it is less.
        expect(await choose(scriptedPsm({ debts: [70n * CASH] }).api, redeem(50n * CASH))).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        expect(
            await choose(scriptedPsm({ debts: [70n * CASH - 1n] }).api, redeem(50n * CASH)),
        ).toEqual(POOL_FED_USDT);
        // Nothing minted yet, so nothing redeemable, however open the breaker.
        expect(await choose(scriptedPsm().api, redeem(CASH))).toEqual(POOL_FED_USDT);
    });

    it("check 3, redeem: the cushion is absolute, so it binds where ten percent would not", async () => {
        // A debt just past 50 CASH plus 10% clears the mint's rule and not the redeem's.
        const tenPercentClear = scriptedPsm({ debts: [55n * CASH + 1n] }).api;
        expect(await choose(tenPercentClear, redeem(50n * CASH))).toEqual(POOL_FED_USDT);
        // 1 CASH needs 21 of debt.
        expect(await choose(scriptedPsm({ debts: [21n * CASH] }).api, redeem(CASH))).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        expect(await choose(scriptedPsm({ debts: [21n * CASH - 1n] }).api, redeem(CASH))).toEqual(
            POOL_FED_USDT,
        );
        // Past 200 CASH ten percent is the larger of the two and takes over: 300 needs 330.
        expect(
            await choose(scriptedPsm({ debts: [330n * CASH] }).api, redeem(300n * CASH)),
        ).toEqual(PSM_AT_DEFAULT_FEE);
        expect(
            await choose(scriptedPsm({ debts: [330n * CASH - 1n] }).api, redeem(300n * CASH)),
        ).toEqual(POOL_FED_USDT);
    });

    it("check 3, redeem: our own in-flight redeems are taken out of the debt first", async () => {
        // 70 of debt serves 50 CASH exactly; one unit already spoken for and it does not.
        const exact = scriptedPsm({ debts: [70n * CASH] }).api;
        expect(await choose(exact, { ...redeem(50n * CASH), reserved: 0n })).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        expect(await choose(exact, { ...redeem(50n * CASH), reserved: 1n })).toEqual(POOL_FED_USDT);
        // More reserved than there is debt is no capacity at all, not a negative one.
        expect(await choose(exact, { ...redeem(CASH), reserved: 100n * CASH })).toEqual(
            POOL_FED_USDT,
        );
        // A mint is judged on headroom, which nothing of ours reserves.
        const clears = scriptedPsm({ debts: [45n * CASH] }).api;
        expect(await choose(clears, { ...mint(50n * CASH), reserved: 100n * CASH })).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
    });

    it("the margin has a floor: a small amount still needs a whole CASH of headroom", async () => {
        // 1 CASH with a 10% margin would need 1.1; the floor makes it 2.
        const twoLeft = scriptedPsm({ debts: [98n * CASH] }).api;
        expect(await choose(twoLeft, mint(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        const underTwo = scriptedPsm({ debts: [98n * CASH + 1n] }).api;
        expect(await choose(underTwo, mint(CASH))).toEqual(POOL_FED_USDT);
    });

    it("the floor is a whole CASH in the underlying's own decimals, not six", async () => {
        const cash = wholeCash(1n, 2);
        const instance = { max_debt: 100n * cash, min_swap_amount: cash, internal_decimals: 2 };
        const approval: Approval = { status: { type: "AllEnabled" }, decimals: 2 };
        const twoLeft = scriptedPsm({ instance, approval, debts: [98n * cash] }).api;
        expect(await choose(twoLeft, mint(cash))).toEqual(PSM_AT_DEFAULT_FEE);
        const underTwo = scriptedPsm({ instance, approval, debts: [98n * cash + 1n] }).api;
        expect(await choose(underTwo, mint(cash))).toEqual(POOL_FED_USDT);
    });

    it("a pair whose decimals differ is the pool, minting or redeeming: a swap is sized a unit for a unit", async () => {
        const debts = [30n * CASH];
        for (const decimals of [2, 18]) {
            const approval: Approval = { status: { type: "AllEnabled" }, decimals };
            const uneven = scriptedPsm({ approval, debts }).api;
            expect(await choose(uneven, mint(CASH))).toEqual(POOL_FED_USDT);
            expect(await choose(uneven, redeem(CASH))).toEqual(POOL_FED_USDT);
        }
        const even = scriptedPsm({ debts }).api;
        expect(await choose(even, mint(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        expect(await choose(even, redeem(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
    });

    it("takes the caller's margin in place of the default, either part of it", async () => {
        // 50 CASH needs 55 of headroom by default, and 52.5 at five percent.
        const tight = scriptedPsm({ debts: [47n * CASH] }).api;
        expect(await choose(tight, mint(50n * CASH))).toEqual(POOL_FED_USDT);
        expect(await choose(tight, { ...mint(50n * CASH), marginBps: 500n })).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        // A redeem of 1 CASH needs 21 of debt by default, and 1 with no margin and no floor.
        const oneLeft = scriptedPsm({ debts: [CASH] }).api;
        expect(await choose(oneLeft, redeem(CASH))).toEqual(POOL_FED_USDT);
        expect(await choose(oneLeft, { ...redeem(CASH), marginBps: 0n, marginFloor: 0n })).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        // A floor of the caller's binds as the default one does: 1 CASH over a floor of 5 needs 6.
        const floored = { ...redeem(CASH), marginFloor: 5n * CASH };
        expect(await choose(scriptedPsm({ debts: [6n * CASH] }).api, floored)).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        expect(await choose(scriptedPsm({ debts: [6n * CASH - 1n] }).api, floored)).toEqual(
            POOL_FED_USDT,
        );
    });

    it("check 4: below the instance's minimum swap is the pool, whatever the headroom", async () => {
        expect(await choose(scriptedPsm().api, mint(CASH - 1n))).toEqual(POOL_FED_USDT);
        expect(await choose(scriptedPsm().api, mint(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
        const redeemable = scriptedPsm({ debts: [30n * CASH] }).api;
        expect(await choose(redeemable, redeem(CASH - 1n))).toEqual(POOL_FED_USDT);
        expect(await choose(redeemable, redeem(CASH))).toEqual(PSM_AT_DEFAULT_FEE);
    });

    it("a fee of the whole amount is the pool: no gross reaches a net through it", async () => {
        expect(await choose(scriptedPsm({ mintingFee: 1_000_000 }).api, mint(CASH))).toEqual(
            POOL_FED_USDT,
        );
        expect(await choose(scriptedPsm({ mintingFee: 999_999 }).api, mint(CASH))).toEqual({
            tier: "psm",
            external: USDT,
            feeRate: 999_999,
        });
        const redeemable = scriptedPsm({ redemptionFee: 1_000_000, debts: [30n * CASH] }).api;
        expect(await choose(redeemable, redeem(CASH))).toEqual(POOL_FED_USDT);
    });

    it("the native and the underlying need no PSM read: the pool and the direct tier", async () => {
        const { api, reads } = scriptedPsm();
        expect(await choose(api, mint(50n * CASH, NATIVE))).toEqual(POOL);
        expect(await choose(api, mint(50n * CASH, INTERNAL))).toEqual(DIRECT);
        expect(reads).toEqual([]);
    });

    it("another asset takes the PSM once approved, and the pool fed with it until then", async () => {
        expect(await choose(scriptedPsm().api, mint(50n * CASH, USDC))).toEqual(POOL_FED_USDC);
        const approved = scriptedPsm({ approvals: [[USDC, LIVE.approval]] }).api;
        expect(await choose(approved, mint(50n * CASH, USDC))).toEqual({
            tier: "psm",
            external: USDC,
            feeRate: 5_000,
        });
    });

    it("returns a read that did not answer on the error channel", async () => {
        const { api } = scriptedPsm();
        api.query.Psm.Psm.getValue = async () => {
            throw new Error("socket closed");
        };
        const error = unwrapErr(await chooseRoute({ assetHub: api }, NETWORK, mint(CASH)));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toBe("socket closed");
    });
});

describe("readRedeemCapacity and mintingOpen", () => {
    it("read the pair's debt and whether it still mints, at the block they are told", async () => {
        const { api, reads } = scriptedPsm({ debts: [7n * CASH] });
        const chain = { assetHub: api };
        expect(unwrapOk(await readRedeemCapacity(chain, NETWORK, USDT))).toBe(7n * CASH);
        expect(unwrapOk(await mintingOpen(chain, NETWORK, USDT))).toBe(true);
        expect(unwrapOk(await mintingOpen(chain, NETWORK, USDC, { at: "finalized" }))).toBe(false);
        expect(reads).toEqual([
            ["PsmDebt", INTERNAL, USDT, BEST],
            ["ExternalAssets", INTERNAL, USDT, BEST],
            ["ExternalAssets", INTERNAL, USDC, { at: "finalized" }],
        ]);
        const halted = scriptedPsm({
            approval: { status: { type: "MintingDisabled" }, decimals: 6 },
        }).api;
        expect(unwrapOk(await mintingOpen({ assetHub: halted }, NETWORK, USDT))).toBe(false);
    });
});

describe("routeAsset and isAssetPoolRoute", () => {
    it("is the native for a bare pool route, the external for either fed tier, the underlying for the direct tier", () => {
        expect(routeAsset(POOL, NETWORK)).toEqual(NATIVE);
        expect(routeAsset(POOL_FED_USDC, NETWORK)).toEqual(USDC);
        expect(routeAsset(PSM_AT_DEFAULT_FEE, NETWORK)).toEqual(USDT);
        expect(routeAsset(DIRECT, NETWORK)).toEqual(INTERNAL);
        expect(isAssetPoolRoute(POOL)).toBe(false);
        expect(isAssetPoolRoute(POOL_FED_USDC)).toBe(true);
        expect(isAssetPoolRoute(PSM_AT_DEFAULT_FEE)).toBe(false);
        expect(isAssetPoolRoute(DIRECT)).toBe(false);
    });
});

describe("withMargin and mintHeadroom", () => {
    it("adds ten percent, never less than the floor", () => {
        const mintFloor = wholeCash(1n, 6);
        const redeemFloor = wholeCash(20n, 6);
        const tenPercent = 1_000n;
        expect(withMargin(100n * CASH, tenPercent, mintFloor)).toBe(110n * CASH);
        expect(withMargin(10n * CASH, tenPercent, mintFloor)).toBe(11n * CASH); // exactly the floor
        expect(withMargin(CASH, tenPercent, mintFloor)).toBe(2n * CASH);
        expect(withMargin(0n, tenPercent, mintFloor)).toBe(CASH);
        // The redeem's floor is twenty CASH, and ten percent still wins past two hundred.
        expect(withMargin(CASH, tenPercent, redeemFloor)).toBe(21n * CASH);
        expect(withMargin(200n * CASH, tenPercent, redeemFloor)).toBe(220n * CASH);
        expect(withMargin(300n * CASH, tenPercent, redeemFloor)).toBe(330n * CASH);
    });

    it("takes the smaller of the aggregate and the normalised own headroom, floored at zero", () => {
        const base = { maxDebt: 100n, weight: 1n, totalWeight: 4n, debt: 0n, totalDebt: 0n };
        expect(mintHeadroom(base)).toBe(25n);
        expect(mintHeadroom({ ...base, totalDebt: 90n })).toBe(10n);
        expect(mintHeadroom({ ...base, debt: 30n, totalDebt: 30n })).toBe(0n);
        expect(mintHeadroom({ ...base, weight: 0n })).toBe(0n);
        expect(mintHeadroom({ ...base, totalWeight: 0n })).toBe(0n);
    });
});

describe("recordedRoute", () => {
    it("gives a resumed job the route its record carries, with no chain to consult", () => {
        // What the record says, not what the PSM would say now: a fee the chain has since changed
        // is still the one the buyer was quoted.
        expect(unwrapOk(recordedRoute({ tier: "psm", external: USDT, feeRate: 5_000 }))).toEqual(
            PSM_AT_DEFAULT_FEE,
        );
        expect(unwrapOk(recordedRoute({ tier: "pool" }))).toEqual(POOL);
        // A store that writes an absent field as null still means the native pool, and so does
        // one that spells the native out: there is one native pool route, not two.
        expect(unwrapOk(recordedRoute({ tier: "pool", external: null }))).toEqual(POOL);
        expect(unwrapOk(recordedRoute({ tier: "pool", external: NATIVE }))).toEqual(POOL);
        expect(unwrapOk(recordedRoute({ tier: "pool", external: USDC }))).toEqual(POOL_FED_USDC);
        expect(unwrapOk(recordedRoute({ tier: "direct" }))).toEqual(DIRECT);
    });

    it("hands out routes nobody can change under another caller", () => {
        expect(Object.isFrozen(unwrapOk(recordedRoute({ tier: "pool" })))).toBe(true);
        expect(Object.isFrozen(unwrapOk(recordedRoute({ tier: "direct" })))).toBe(true);
    });

    it("refuses a record it would have to guess about, naming what it saw", () => {
        const refused = (record: unknown, message: RegExp) =>
            expect(unwrapErr(recordedRoute(record)).message).toMatch(message);
        refused(undefined, /must be an object/);
        refused({}, /unknown conversion tier 'undefined'/);
        refused({ tier: "teleport" }, /unknown conversion tier 'teleport'/);
        refused({ tier: "pool", external: "USDT" }, /not a location: 'USDT'/);
        refused({ tier: "psm", external: USDT }, /fee rate short of the whole amount: 'undefined'/);
        refused({ tier: "psm", external: USDT, feeRate: 0.5 }, /whole amount: '0.5'/);
        // A whole Permill keeps nothing, so no mint could be sized against it.
        refused({ tier: "psm", external: USDT, feeRate: 1_000_000 }, /whole amount: '1000000'/);
        refused(
            { tier: "psm", external: { parents: 0 }, feeRate: 5_000 },
            /external asset location: '\{"parents":0\}'/,
        );
        refused({ tier: "psm", external: NATIVE, feeRate: 5_000 }, /native as its external/);
        refused(
            { tier: "pool", external: { parents: 0, interior: { type: "Nope", value: 7n } } },
            /not a location: '\{"parents":0,"interior":\{"type":"Nope","value":"7"\}\}'/,
        );
    });

    it("takes a location's shape and nothing looser", () => {
        const pool = (external: unknown) => recordedRoute({ tier: "pool", external });
        expect(pool({ parents: 300, interior: { type: "Here" } }).ok).toBe(false);
        expect(pool({ parents: 0, interior: { type: "Nope", value: [] } }).ok).toBe(false);
        expect(pool({ parents: 0, interior: { type: "X1" } }).ok).toBe(false);
        expect(pool({ parents: 0, interior: { type: "X1", value: null } }).ok).toBe(false);
        expect(pool({ parents: 1, interior: { type: "Here" } }).ok).toBe(true);
        expect(pool(USDT).ok).toBe(true);
    });

    it("refuses a route saved with a replacer that flattens its bigints", () => {
        // Such a location would pass for one and then equal no live location, so it stops here.
        const flattened = (flatten: (value: bigint) => unknown) =>
            JSON.parse(
                JSON.stringify(PSM_AT_DEFAULT_FEE, (_key, value: unknown) =>
                    typeof value === "bigint" ? flatten(value) : value,
                ),
            );
        expect(unwrapErr(recordedRoute(flattened(String))).message).toMatch(
            /external asset location: .*"type":"GeneralIndex","value":"1984"/,
        );
        expect(recordedRoute(flattened(Number)).ok).toBe(false);
    });

    it("wants a bigint in each place a location holds one", () => {
        const pool = (junction: unknown) =>
            recordedRoute({
                tier: "pool",
                external: { parents: 0, interior: { type: "X1", value: junction } },
            });
        const consensus = (network: unknown) => pool({ type: "GlobalConsensus", value: network });
        expect(pool({ type: "GeneralIndex", value: 7n }).ok).toBe(true);
        expect(pool({ type: "GeneralIndex", value: 7 }).ok).toBe(false);
        expect(pool({ type: "GeneralIndex", value: "7" }).ok).toBe(false);
        // A tag holding anything but digits, or anything beside them, stands for no bigint.
        expect(pool({ type: "GeneralIndex", value: { $bigint: "0x7" } }).ok).toBe(false);
        expect(pool({ type: "GeneralIndex", value: { $bigint: "7", more: 1 } }).ok).toBe(false);
        expect(pool({ type: "AccountIndex64", value: { index: 7n } }).ok).toBe(true);
        expect(pool({ type: "AccountIndex64", value: { index: "7" } }).ok).toBe(false);
        expect(consensus({ type: "Ethereum", value: { chain_id: 1n } }).ok).toBe(true);
        expect(consensus({ type: "Ethereum", value: { chain_id: "1" } }).ok).toBe(false);
        const fork = (block_number: unknown) =>
            consensus({ type: "ByFork", value: { block_number, block_hash: "0x00" } });
        expect(fork(9n).ok).toBe(true);
        expect(fork(9).ok).toBe(false);
    });
});

describe("encodeRoute", () => {
    // An asset off Asset Hub: a bigint inside a network id, and a field left undefined.
    const WETH: Location = {
        parents: 2,
        interior: {
            type: "X2",
            value: [
                { type: "GlobalConsensus", value: { type: "Ethereum", value: { chain_id: 1n } } },
                {
                    type: "AccountKey20",
                    value: {
                        network: undefined,
                        key: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
                    },
                },
            ],
        },
    };
    const POOL_FED_WETH: ConversionRoute = { tier: "pool", external: WETH };

    it("writes a route JSON takes, and recordedRoute reads the same route back", () => {
        // A live route holds bigints, which JSON refuses: a caller that saves text needs this.
        expect(() => JSON.stringify(PSM_AT_DEFAULT_FEE)).toThrow();
        for (const route of [POOL, DIRECT, PSM_AT_DEFAULT_FEE, POOL_FED_USDC, POOL_FED_WETH]) {
            const saved: unknown = JSON.parse(JSON.stringify(encodeRoute(route)));
            expect(unwrapOk(recordedRoute(saved))).toEqual(route);
        }
    });

    it("gives back locations that still equal the live ones", () => {
        for (const route of [PSM_AT_DEFAULT_FEE, POOL_FED_WETH]) {
            const saved: unknown = JSON.parse(JSON.stringify(encodeRoute(route)));
            const back = routeAsset(unwrapOk(recordedRoute(saved)), NETWORK);
            expect(sameLocation(back, routeAsset(route, NETWORK))).toBe(true);
        }
    });

    it("writes each bigint as its digits under $bigint, and nothing else differently", () => {
        expect(encodeRoute(PSM_AT_DEFAULT_FEE)).toEqual({
            tier: "psm",
            external: {
                parents: 0,
                interior: {
                    type: "X2",
                    value: [
                        { type: "PalletInstance", value: 50 },
                        { type: "GeneralIndex", value: { $bigint: "1984" } },
                    ],
                },
            },
            feeRate: 5_000,
        });
    });
});
