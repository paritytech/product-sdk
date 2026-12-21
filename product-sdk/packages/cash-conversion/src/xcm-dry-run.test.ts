// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// What a dry run credited to an account, read off its events: the native's deposits, a token's,
// and one token's alone when its id is named.

import { AccountId } from "polkadot-api";
import { describe, expect, it } from "vitest";
import { creditedTo, forwardedTo, trappedIn, xcmErrorName } from "./xcm-dry-run.js";

const WHO = AccountId(0).dec(new Uint8Array(32).fill(0xaa));
const WHO_HEX = `0x${"aa".repeat(32)}`;
const OTHER = AccountId(0).dec(new Uint8Array(32).fill(0xbb));

const deposited = (assetId: number, amount: bigint, who = WHO) => ({
    type: "Assets",
    value: { type: "Deposited", value: { asset_id: assetId, who, amount } },
});
const deposit = (amount: bigint, who = WHO) => ({
    type: "Balances",
    value: { type: "Deposit", value: { who, amount } },
});

describe("creditedTo", () => {
    it("sums the account's deposits of the named token alone, of every token when none is named, and of the native apart", () => {
        const events = [
            deposited(1337, 5n),
            deposited(50_000_413, 7n),
            deposited(1337, 100n, OTHER),
            deposit(9n),
            deposit(100n, OTHER),
        ];
        expect(creditedTo(events, WHO_HEX, "asset", 1337)).toBe(5n);
        expect(creditedTo(events, WHO_HEX, "asset", 1984)).toBe(0n);
        expect(creditedTo(events, WHO_HEX, "asset")).toBe(12n);
        expect(creditedTo(events, WHO_HEX, "native")).toBe(9n);
    });
});

describe("forwardedTo", () => {
    it("picks the program sent to the named sibling and nothing else", () => {
        const toSibling = (paraId: number, program: string) => [
            {
                type: "V5",
                value: {
                    parents: 1,
                    interior: { type: "X1", value: { type: "Parachain", value: paraId } },
                },
            },
            [program],
        ];
        const effects = {
            forwarded_xcms: [toSibling(1000, "to asset hub"), toSibling(1004, "to people")],
        };
        expect(forwardedTo(effects, 1004)).toBe("to people");
        expect(forwardedTo(effects, 2034)).toBeNull();
        expect(forwardedTo({}, 1004)).toBeNull();
    });
});

describe("trappedIn", () => {
    it("sums every fungible the dry run trapped and ignores the rest of the events", () => {
        const trapped = (amounts: bigint[]) => ({
            type: "PolkadotXcm",
            value: {
                type: "AssetsTrapped",
                value: {
                    assets: {
                        type: "V5",
                        value: amounts.map((value) => ({ fun: { type: "Fungible", value } })),
                    },
                },
            },
        });
        const events = [
            trapped([5n, 7n]),
            { type: "PolkadotXcm", value: { type: "Sent" } },
            trapped([1n]),
            { type: "Balances", value: { type: "Deposit", value: { amount: 100n } } },
        ];
        expect(trappedIn(events)).toBe(13n);
        expect(trappedIn([])).toBe(0n);
    });
});

describe("xcmErrorName", () => {
    it("names the error wherever the outcome carries it", () => {
        expect(xcmErrorName({ type: "Complete" })).toBe("Complete");
        expect(xcmErrorName({ type: "Error", value: { error: { type: "Barrier" } } })).toBe(
            "Barrier",
        );
        expect(
            xcmErrorName({
                type: "Incomplete",
                value: { error: { error: { type: "TooExpensive" } } },
            }),
        ).toBe("TooExpensive");
        expect(
            xcmErrorName({ type: "Incomplete", value: { error: { type: "NotHoldingFees" } } }),
        ).toBe("NotHoldingFees");
        expect(xcmErrorName({ type: "Incomplete" })).toBe("Incomplete");
    });
});
