// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// What the pipeline reads off a submitted program: the first block it is in, over a watch driven
// by hand, and the conversion that block reports, over events read back through Asset Hub's own
// codecs so a renamed event or field fails here.

import { paseo_asset_hub } from "@parity/product-sdk-descriptors/paseo-asset-hub";
import { isErrorOf, unwrapOk } from "@parity/result";
import { AccountId, getTypedCodecs } from "polkadot-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Location, NATIVE, assetHubLocal } from "./asset.js";
import { CashConversionError } from "./errors.js";
import type { Inclusion, TxWatch, TxWatchEvent } from "./funding-program.js";
import { includedInBlock, isConverted, sentAmountOf } from "./pipeline.js";
import type { ConversionRoute } from "./route.js";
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
const CASH = NETWORK.cash.location;
const USDT = assetHubLocal(1984);
const USDC = assetHubLocal(1337);
const PSM: ConversionRoute = { tier: "psm", external: USDT, feeRate: 5_000 };
const POOL: ConversionRoute = { tier: "pool" };
const POOL_FED_USDC: ConversionRoute = { tier: "pool", external: USDC };
const DIRECT: ConversionRoute = { tier: "direct" };

type Observer = Parameters<TxWatch["subscribe"]>[0];

/** A watch the test drives by hand, counting how often it was let go. */
function handWatch(onSubscribe?: (observer: Observer) => void) {
    let observer: Observer | undefined;
    let letGo = 0;
    const watch: TxWatch = {
        subscribe: (given) => {
            observer = given;
            onSubscribe?.(given);
            return {
                unsubscribe: () => {
                    letGo += 1;
                },
            };
        },
    };
    return {
        watch,
        emit: (event: TxWatchEvent) => observer?.next(event),
        fail: (error: unknown) => observer?.error(error),
        end: () => observer?.complete(),
        letGo: () => letGo,
    };
}

const inclusion = (over: Partial<Inclusion> = {}): Inclusion => ({
    txHash: "0xabc",
    ok: true,
    events: [],
    block: { hash: "0xb10c", number: 12 },
    ...over,
});

describe("includedInBlock", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** The outcome so far, without waiting for one. */
    function follow(watch: TxWatch, timeoutMs = 60_000) {
        let outcome: unknown = "pending";
        includedInBlock(watch, timeoutMs, "funding program submit").then(
            (included) => {
                outcome = included;
            },
            (error: unknown) => {
                outcome = error;
            },
        );
        return async () => {
            await vi.advanceTimersByTimeAsync(0);
            return outcome;
        };
    }

    it("resolves with the outcome in the first best block that holds the transaction, and lets the watch go", async () => {
        const { watch, emit, letGo } = handWatch();
        const outcome = follow(watch);
        emit({ type: "created", txHash: "0xabc" });
        emit({ type: "broadcasted", txHash: "0xabc" });
        expect(await outcome()).toBe("pending");
        emit({ type: "inBestBlock", ...inclusion() });
        expect(await outcome()).toEqual({ type: "inBestBlock", ...inclusion() });
        expect(letGo()).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("resolves at finality when no best block was reported first", async () => {
        const { watch, emit } = handWatch();
        const outcome = follow(watch);
        emit({ type: "finalized", ...inclusion({ block: { hash: "0xf1", number: 9 } }) });
        expect(await outcome()).toMatchObject({ block: { hash: "0xf1", number: 9 } });
    });

    it("carries a failed dispatch as an outcome, not a failure: the fee was paid and the caller describes it", async () => {
        const { watch, emit } = handWatch();
        const outcome = follow(watch);
        const dispatchError = { type: "Module", value: { type: "Psm", value: "MintingStopped" } };
        emit({ type: "inBestBlock", ...inclusion({ ok: false, dispatchError }) });
        expect(await outcome()).toMatchObject({ ok: false, dispatchError });
    });

    it("keeps waiting when the transaction left the best chain, and settles once on the first outcome it is given", async () => {
        const { watch, emit, letGo } = handWatch();
        const outcome = follow(watch);
        emit({ type: "notInBestBlock", txHash: "0xabc" });
        expect(await outcome()).toBe("pending");
        emit({ type: "inBestBlock", ...inclusion({ block: { hash: "0x01", number: 1 } }) });
        emit({ type: "finalized", ...inclusion({ block: { hash: "0x02", number: 2 } }) });
        expect(await outcome()).toMatchObject({ block: { hash: "0x01", number: 1 } });
        expect(letGo()).toBe(1);
    });

    it("fails by name once the bound has passed without a block, and lets the watch go", async () => {
        const { watch, letGo } = handWatch();
        const outcome = follow(watch, 60_000);
        await vi.advanceTimersByTimeAsync(59_999);
        expect(await outcome()).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        const error = await outcome();
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect((error as Error).message).toBe("funding program submit not in a block after 60s");
        expect(letGo()).toBe(1);
    });

    it("fails as the watch does, and when the watch ends before any block", async () => {
        const failing = handWatch();
        const failed = follow(failing.watch);
        const cause = new Error("invalid transaction");
        failing.fail(cause);
        expect(await failed()).toBe(cause);
        expect(failing.letGo()).toBe(1);
        expect(vi.getTimerCount()).toBe(0);

        const ending = handWatch();
        const ended = follow(ending.watch);
        ending.end();
        const error = await ended();
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect((error as Error).message).toBe(
            "funding program submit watch ended before any block",
        );
        expect(ending.letGo()).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("fails with an error even where the watch failed with something else, which it carries", async () => {
        const { watch, fail } = handWatch();
        const outcome = follow(watch);
        const cause = { type: "Invalid", value: { type: "Payment" } };
        fail(cause);
        const error = await outcome();
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect((error as Error).cause).toBe(cause);
    });

    it("still gives the outcome when letting the watch go throws, since nothing else would", async () => {
        let observer: Observer | undefined;
        const watch: TxWatch = {
            subscribe: (given) => {
                observer = given;
                return {
                    unsubscribe: () => {
                        throw new Error("teardown failed");
                    },
                };
            },
        };
        const outcome = follow(watch);
        expect(() => observer?.next({ type: "inBestBlock", ...inclusion() })).toThrow(
            "teardown failed",
        );
        expect(await outcome()).toMatchObject({ txHash: "0xabc" });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("fails at once, with no timer left, when the watch cannot be subscribed to", async () => {
        const cause = new Error("client destroyed");
        const watch: TxWatch = {
            subscribe: () => {
                throw cause;
            },
        };
        expect(await follow(watch)()).toBe(cause);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("lets go of a watch that reports the block while it is being subscribed to", async () => {
        const { watch, letGo } = handWatch((observer) =>
            observer.next({ type: "inBestBlock", ...inclusion() }),
        );
        expect(await follow(watch)()).toMatchObject({ txHash: "0xabc" });
        expect(letGo()).toBe(1);
    });
});

const codecs = await getTypedCodecs(paseo_asset_hub);
const ACCOUNT = AccountId(0).dec(new Uint8Array(32).fill(7));

/** An event as Asset Hub's own codec reads it back, so its name and fields are the runtime's. */
function chainEvent(pallet: "AssetConversion" | "Psm", name: string, value: unknown) {
    const codec = (
        codecs.event[pallet] as unknown as Record<
            string,
            { enc(value: never): Uint8Array; dec(bytes: Uint8Array): unknown }
        >
    )[name];
    return { type: pallet, value: { type: name, value: codec.dec(codec.enc(value as never)) } };
}

/** A pool swap along `path`, each hop its asset and the amount of it. */
const swap = (...path: Array<[Location, bigint]>) =>
    chainEvent("AssetConversion", "SwapCreditExecuted", {
        amount_in: path[0][1],
        amount_out: path.at(-1)?.[1],
        path,
    });

const minted = () =>
    chainEvent("Psm", "Minted", {
        who: ACCOUNT,
        internal_asset: CASH,
        external_asset: USDT,
        external_consumed: 5_125_629n,
        internal_received: 5_100_000n,
        internal_fee: 25_629n,
    });

describe("isConverted", () => {
    it("takes the mint on the PSM tier, and not the swap its fee went through", () => {
        const feeSwap = swap([USDT, 2_363n], [NATIVE, 25_030_650n]);
        expect(isConverted(PSM, NETWORK, { ok: true, events: [feeSwap, minted()] })).toBe(true);
        expect(isConverted(PSM, NETWORK, { ok: true, events: [feeSwap] })).toBe(false);
    });

    it("takes an exchange into CASH on the pool tier, fed with the native or with an asset", () => {
        const intoCash = swap([NATIVE, 48_000_000_000n], [CASH, 5_100_000n]);
        expect(isConverted(POOL, NETWORK, { ok: true, events: [intoCash] })).toBe(true);
        expect(isConverted(POOL_FED_USDC, NETWORK, { ok: true, events: [intoCash] })).toBe(true);
        expect(isConverted(POOL, NETWORK, { ok: true, events: [minted()] })).toBe(false);
        expect(isConverted(POOL, NETWORK, { ok: true, events: [] })).toBe(false);
    });

    it("does not take the swaps a fee paid in the asset went through on the pool tier, which do not end in CASH", () => {
        const feeSwap = swap([USDC, 2_257n], [NATIVE, 22_689_570n]);
        const intoNative = swap([USDC, 11_891_118n], [NATIVE, 119_522_965_568n]);
        const intoCash = swap([NATIVE, 119_522_965_568n], [CASH, 26_987_036n]);
        const feeRefund = swap([NATIVE, 3_000_000n], [USDC, 298n]);
        const converted = { ok: true, events: [feeSwap, intoNative, intoCash, feeRefund] };
        expect(isConverted(POOL_FED_USDC, NETWORK, converted)).toBe(true);
        const feeOnly = { ok: true, events: [feeSwap, intoNative, feeRefund] };
        expect(isConverted(POOL_FED_USDC, NETWORK, feeOnly)).toBe(false);
    });

    it("matches the event by its pallet and its name together, not by either alone", () => {
        const mintedElsewhere = { type: "Balances", value: { type: "Minted", value: {} } };
        const otherPsmEvent = { type: "Psm", value: { type: "Redeemed", value: {} } };
        expect(
            isConverted(PSM, NETWORK, { ok: true, events: [mintedElsewhere, otherPsmEvent] }),
        ).toBe(false);
        const intoCash = {
            path: [
                [NATIVE, 10n],
                [CASH, 3n],
            ],
            amount_in: 10n,
            amount_out: 3n,
        };
        const swapElsewhere = {
            type: "Revive",
            value: { type: "SwapCreditExecuted", value: intoCash },
        };
        const otherPoolEvent = {
            type: "AssetConversion",
            value: { type: "SwapExecuted", value: intoCash },
        };
        expect(
            isConverted(POOL, NETWORK, { ok: true, events: [swapElsewhere, otherPoolEvent] }),
        ).toBe(false);
    });

    it("takes the direct tier's successful send as the conversion: it exchanges nothing", () => {
        expect(isConverted(DIRECT, NETWORK, { ok: true, events: [] })).toBe(true);
    });

    it("takes nothing from a transaction that failed, whatever its events", () => {
        const intoCash = swap([NATIVE, 48_000_000_000n], [CASH, 5_100_000n]);
        expect(isConverted(PSM, NETWORK, { ok: false, events: [minted()] })).toBe(false);
        expect(isConverted(POOL, NETWORK, { ok: false, events: [intoCash] })).toBe(false);
        expect(isConverted(DIRECT, NETWORK, { ok: false, events: [] })).toBe(false);
    });
});

describe("sentAmountOf", () => {
    it("reads what the exchange into CASH returned on the pool tier fed with the native", () => {
        const events = [swap([NATIVE, 48_000_000_000n], [CASH, 5_113_245n])];
        expect(sentAmountOf(POOL, NETWORK, events)).toBe(5_113_245n);
    });

    it("passes over the swaps the fee went through, before the program and after it, which do not end in CASH", () => {
        const events = [
            swap([USDC, 2_257n], [NATIVE, 22_689_570n]),
            swap([USDC, 11_891_118n], [NATIVE, 119_522_965_568n]),
            swap([NATIVE, 119_522_965_568n], [CASH, 26_987_036n]),
            swap([NATIVE, 3_000_000n], [USDC, 298n]),
        ];
        expect(sentAmountOf(POOL_FED_USDC, NETWORK, events)).toBe(26_987_036n);
    });

    it("reads the last exchange into CASH when the events hold more than one", () => {
        const events = [swap([NATIVE, 10n], [CASH, 3n]), swap([NATIVE, 20n], [CASH, 7n])];
        expect(sentAmountOf(POOL, NETWORK, events)).toBe(7n);
    });

    it("reads a two-hop swap by where it ends", () => {
        const events = [swap([USDC, 100n], [NATIVE, 50n], [CASH, 9n])];
        expect(sentAmountOf(POOL_FED_USDC, NETWORK, events)).toBe(9n);
    });

    it("is null where the events do not say: no swap, or none that ends in this network's CASH", () => {
        expect(sentAmountOf(POOL, NETWORK, [])).toBeNull();
        expect(sentAmountOf(POOL, NETWORK, [minted()])).toBeNull();
        expect(sentAmountOf(POOL, NETWORK, [swap([NATIVE, 10n], [USDT, 3n])])).toBeNull();
    });

    it("reads only the pool's own credit swap: not another pallet's event of that name, nor the pool's other swap event", () => {
        const intoCash = {
            path: [
                [NATIVE, 10n],
                [CASH, 3n],
            ],
            amount_in: 10n,
            amount_out: 3n,
        };
        const elsewhere = {
            type: "Revive",
            value: { type: "SwapCreditExecuted", value: intoCash },
        };
        const otherSwap = {
            type: "AssetConversion",
            value: { type: "SwapExecuted", value: intoCash },
        };
        expect(sentAmountOf(POOL, NETWORK, [elsewhere, otherSwap])).toBeNull();
    });

    it("is null where the swap's amount is not one a chain event carries", () => {
        const odd = {
            path: [
                [NATIVE, 10n],
                [CASH, 3n],
            ],
            amount_in: 10n,
            amount_out: 3,
        };
        const event = {
            type: "AssetConversion",
            value: { type: "SwapCreditExecuted", value: odd },
        };
        expect(sentAmountOf(POOL, NETWORK, [event])).toBeNull();
    });

    it("is null on the PSM and direct tiers, whose figure is known before the submit", () => {
        const events = [swap([NATIVE, 10n], [CASH, 3n])];
        expect(sentAmountOf(PSM, NETWORK, events)).toBeNull();
        expect(sentAmountOf(DIRECT, NETWORK, events)).toBeNull();
    });
});
