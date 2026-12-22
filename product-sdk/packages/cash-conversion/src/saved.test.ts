// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The saved forms of a tick's state, of a sizing, of a quote and of a run's state: each survives
// JSON with its bigints whole, and a reader refuses a record that misses a field or holds another
// kind of value in one.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import { assetHubLocal } from "./asset.js";
import { CashConversionError } from "./errors.js";
import { type TickState, freshTickState } from "./pipeline.js";
import type { FundingQuote } from "./quote.js";
import { encodeRoute } from "./route.js";
import { type FundingRunState, freshFundingRunState } from "./run.js";
import {
    encodeQuote,
    encodeRunState,
    encodeSizing,
    encodeTickState,
    recordedQuote,
    recordedRunState,
    recordedSizing,
    recordedTickState,
} from "./saved.js";
import type { AssetSizing, NativeSizing } from "./sizing.js";

/** An amount no JSON number holds exactly. */
const WIDE = 2n ** 64n + 1n;

/** A state with every field set, and no two fields of a kind holding the same value. */
const MID_RUN: TickState = {
    attempts: 2,
    psmRefusals: 1,
    xcmSubmitted: true,
    peopleAtXcm: WIDE,
    fundsSeenAt: 1_700_000_000_000,
    nonceAtSubmit: 7,
    inclusionBlock: 123_456,
    inclusionHash: "0xab",
    arrived: false,
    rejections: 3,
    lastRejection: "Token.FundsUnavailable",
    sentToPeople: 5_100_000n,
    peopleFeeCash: 0n,
};

/** One value of each kind a saved field could hold. */
const SAMPLES = {
    count: 4,
    fraction: 1.5,
    negative: -1,
    endless: Number.POSITIVE_INFINITY,
    amount: 9n,
    debt: -9n,
    flag: true,
    text: "0xcd",
};

/** The samples each field of a state takes. A time may be a fraction, as a caller's clock gives it. */
const TAKES: Record<keyof TickState, readonly (keyof typeof SAMPLES)[]> = {
    attempts: ["count"],
    psmRefusals: ["count"],
    xcmSubmitted: ["flag"],
    peopleAtXcm: ["amount"],
    fundsSeenAt: ["count", "fraction"],
    nonceAtSubmit: ["count"],
    inclusionBlock: ["count"],
    inclusionHash: ["text"],
    arrived: ["flag"],
    rejections: ["count"],
    lastRejection: ["text"],
    sentToPeople: ["amount"],
    peopleFeeCash: ["amount"],
};

const NATIVE_SIZING: NativeSizing = {
    feesIn: "native",
    remoteFeeBuffer: 1_000n,
    keepNativeForFees: 2_000n,
    askedDeposit: WIDE,
};

const ASSET_SIZING: AssetSizing = {
    feesIn: "asset",
    remoteFeeBuffer: 1_000n,
    quotedDeposit: 5_000_000n,
    askedDeposit: 5_050_000n,
    dispatchFee: 300n,
    heldBack: 0n,
};

const throughJson = (saved: unknown): unknown => JSON.parse(JSON.stringify(saved));

/** `record` as a store that flattens bigints would hand it back. */
const flattened = (record: object, flatten: (value: bigint) => unknown): unknown =>
    JSON.parse(
        JSON.stringify(record, (_key, value: unknown) =>
            typeof value === "bigint" ? flatten(value) : value,
        ),
    );

const without = (record: object, field: string): object =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== field));

describe("encodeTickState", () => {
    it("writes a state JSON takes, and recordedTickState reads the same state back", () => {
        // A state holds bigints, which JSON refuses: a caller that saves text needs this.
        expect(() => JSON.stringify(MID_RUN)).toThrow();
        for (const state of [freshTickState(), MID_RUN]) {
            expect(unwrapOk(recordedTickState(throughJson(encodeTickState(state))))).toEqual(state);
        }
    });

    it("writes each bigint as its digits under $bigint, and nothing else differently", () => {
        expect(encodeTickState(MID_RUN)).toEqual({
            ...MID_RUN,
            peopleAtXcm: { $bigint: "18446744073709551617" },
            sentToPeople: { $bigint: "5100000" },
            peopleFeeCash: { $bigint: "0" },
        });
    });
});

describe("recordedTickState", () => {
    const refused = (record: unknown, message: RegExp) => {
        const error = unwrapErr(recordedTickState(record));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toMatch(message);
    };
    const holding = (field: keyof TickState, value: unknown) => ({ ...MID_RUN, [field]: value });

    it("takes a state as a tick left it, with no encoding between", () => {
        expect(unwrapOk(recordedTickState(MID_RUN))).toEqual(MID_RUN);
        expect(unwrapOk(recordedTickState(freshTickState()))).toEqual(freshTickState());
    });

    it("refuses a value that is not an object", () => {
        for (const record of [undefined, null, "state", 7]) {
            refused(record, /a recorded tick state must be an object/);
        }
    });

    it("refuses a record that misses any one field, naming it", () => {
        // Also where the field may be null: a field that is not there says nothing, and a state
        // filled in for it could forget a submit whose answer is still owed.
        for (const state of [MID_RUN, freshTickState()]) {
            for (const field of Object.keys(state)) {
                refused(
                    without(state, field),
                    new RegExp(`tick state whose ${field} is not .*: 'undefined'`),
                );
            }
        }
    });

    it("takes null only in the fields a fresh state leaves null", () => {
        const fresh = freshTickState();
        for (const field of Object.keys(MID_RUN) as (keyof TickState)[]) {
            expect([field, recordedTickState(holding(field, null)).ok]).toEqual([
                field,
                fresh[field] === null,
            ]);
        }
    });

    it("takes in each field the kind of value a tick writes there, and no other", () => {
        for (const field of Object.keys(TAKES) as (keyof TickState)[]) {
            for (const [sample, value] of Object.entries(SAMPLES)) {
                const read = recordedTickState(holding(field, value));
                expect([field, sample, read.ok]).toEqual([
                    field,
                    sample,
                    TAKES[field].includes(sample as keyof typeof SAMPLES),
                ]);
                if (read.ok) expect(read.value[field]).toBe(value);
            }
        }
    });

    it("names the field it refuses, what it takes there and what it saw", () => {
        refused(
            holding("attempts", 1.5),
            /^tick state whose attempts is not a whole number not below zero: '1\.5'$/,
        );
        refused(holding("xcmSubmitted", 1), /xcmSubmitted is not true or false: '1'$/);
        // What the record held, as it was saved.
        refused(
            holding("rejections", { $bigint: "3" }),
            /rejections is not a whole number not below zero: '\{"\$bigint":"3"\}'$/,
        );
        refused(
            holding("peopleAtXcm", -9n),
            /peopleAtXcm is not an amount not below zero: '"-9"'$/,
        );
        refused(
            holding("fundsSeenAt", "now"),
            /fundsSeenAt is not a time in milliseconds or null: 'now'$/,
        );
        refused(holding("inclusionHash", 171), /inclusionHash is not a string or null: '171'$/);
        refused(
            holding("nonceAtSubmit", -1),
            /nonceAtSubmit is not a whole number not below zero or null: '-1'$/,
        );
        refused(
            holding("sentToPeople", 5_100_000),
            /sentToPeople is not an amount not below zero or null: '5100000'$/,
        );
    });

    it("refuses a state saved with a replacer that flattens its bigints", () => {
        refused(
            flattened(MID_RUN, String),
            /peopleAtXcm is not an amount not below zero: '18446744073709551617'/,
        );
        // As a number the amount above is already another one.
        refused(flattened(MID_RUN, Number), /peopleAtXcm is not an amount/);
    });

    it("wants digits and nothing else under $bigint", () => {
        refused(holding("peopleAtXcm", { $bigint: "-1" }), /peopleAtXcm is not an amount/);
        refused(holding("peopleAtXcm", { $bigint: "0x7" }), /peopleAtXcm is not an amount/);
        refused(holding("peopleAtXcm", { $bigint: "7", more: 1 }), /'\{"\$bigint":"7","more":1\}'/);
        refused(holding("peopleAtXcm", { $bigint: 7 }), /peopleAtXcm is not an amount/);
    });

    it("leaves out a field the state does not have", () => {
        expect(unwrapOk(recordedTickState({ ...MID_RUN, phase: "converting" }))).toEqual(MID_RUN);
    });

    it("puts a record that throws when read on the Result", () => {
        const thrown = new Error("the store went away");
        const record = Object.defineProperty({ ...MID_RUN }, "attempts", {
            get: () => {
                throw thrown;
            },
        });
        const error = unwrapErr(recordedTickState(record));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.cause).toBe(thrown);
    });
});

describe("encodeSizing", () => {
    it("writes a sizing JSON takes, and recordedSizing reads the same sizing back", () => {
        expect(() => JSON.stringify(NATIVE_SIZING)).toThrow();
        for (const sizing of [NATIVE_SIZING, ASSET_SIZING]) {
            expect(unwrapOk(recordedSizing(throughJson(encodeSizing(sizing))))).toEqual(sizing);
        }
    });

    it("writes each bigint as its digits under $bigint, and nothing else differently", () => {
        expect(encodeSizing(NATIVE_SIZING)).toEqual({
            feesIn: "native",
            remoteFeeBuffer: { $bigint: "1000" },
            keepNativeForFees: { $bigint: "2000" },
            askedDeposit: { $bigint: "18446744073709551617" },
        });
    });
});

describe("recordedSizing", () => {
    const refused = (record: unknown, message: RegExp) => {
        const error = unwrapErr(recordedSizing(record));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toMatch(message);
    };

    it("takes a sizing as it was returned, with no encoding between", () => {
        expect(unwrapOk(recordedSizing(NATIVE_SIZING))).toEqual(NATIVE_SIZING);
        expect(unwrapOk(recordedSizing(ASSET_SIZING))).toEqual(ASSET_SIZING);
    });

    it("refuses a value that is not an object", () => {
        for (const record of [undefined, null, "sizing", 7]) {
            refused(record, /a recorded sizing must be an object/);
        }
    });

    it("refuses a record that does not say which of the two sizings it is", () => {
        refused(without(NATIVE_SIZING, "feesIn"), /feesIn is not 'native' or 'asset': 'undefined'/);
        refused({ ...NATIVE_SIZING, feesIn: "cash" }, /feesIn is not 'native' or 'asset': 'cash'/);
    });

    it("refuses a record that misses any one figure of its sizing, naming it", () => {
        for (const sizing of [NATIVE_SIZING, ASSET_SIZING]) {
            for (const field of Object.keys(sizing).filter((key) => key !== "feesIn")) {
                refused(
                    without(sizing, field),
                    new RegExp(
                        `sizing whose ${field} is not an amount not below zero: 'undefined'`,
                    ),
                );
            }
        }
    });

    it("wants every figure as a bigint not below zero", () => {
        for (const sizing of [NATIVE_SIZING, ASSET_SIZING]) {
            for (const field of Object.keys(sizing).filter((key) => key !== "feesIn")) {
                for (const value of [-1n, 5, "5", null, { $bigint: "-1" }]) {
                    refused(
                        { ...sizing, [field]: value },
                        new RegExp(`sizing whose ${field} is not`),
                    );
                }
            }
        }
    });

    it("refuses a sizing saved with a replacer that flattens its bigints", () => {
        refused(flattened(ASSET_SIZING, String), /remoteFeeBuffer is not an amount .*: '1000'/);
        refused(flattened(ASSET_SIZING, Number), /remoteFeeBuffer is not an amount .*: '1000'/);
    });

    it("reads the figures of the sizing feesIn names and leaves the rest out", () => {
        const both = { ...ASSET_SIZING, ...NATIVE_SIZING };
        expect(unwrapOk(recordedSizing(both))).toEqual(NATIVE_SIZING);
        expect(unwrapOk(recordedSizing({ ...both, feesIn: "asset" }))).toEqual({
            ...ASSET_SIZING,
            askedDeposit: WIDE,
        });
        // A native sizing holds none of an asset sizing's own figures.
        refused(
            { ...NATIVE_SIZING, feesIn: "asset" },
            /sizing whose quotedDeposit is not an amount/,
        );
        refused({ ...ASSET_SIZING, feesIn: "native" }, /sizing whose keepNativeForFees is not an/);
    });
});

/** A quote on the PSM, whose route names its asset with a bigint. */
const PSM_QUOTE: FundingQuote = {
    target: WIDE,
    slippageBps: 100n,
    route: { tier: "psm", external: assetHubLocal(1984), feeRate: 5_000 },
    sizing: ASSET_SIZING,
};

const NATIVE_QUOTE: FundingQuote = {
    target: 10_000_000n,
    slippageBps: 0n,
    route: { tier: "pool" },
    sizing: NATIVE_SIZING,
};

describe("encodeQuote", () => {
    it("writes a quote JSON takes, and recordedQuote reads the same quote back", () => {
        expect(() => JSON.stringify(PSM_QUOTE)).toThrow();
        for (const quote of [PSM_QUOTE, NATIVE_QUOTE]) {
            expect(unwrapOk(recordedQuote(throughJson(encodeQuote(quote))))).toEqual(quote);
        }
    });

    it("writes its route and its sizing as their own saved forms write them", () => {
        expect(encodeQuote(PSM_QUOTE)).toEqual({
            target: { $bigint: "18446744073709551617" },
            slippageBps: { $bigint: "100" },
            route: encodeRoute(PSM_QUOTE.route),
            sizing: encodeSizing(ASSET_SIZING),
        });
    });
});

describe("recordedQuote", () => {
    const refused = (record: unknown, message: RegExp) => {
        const error = unwrapErr(recordedQuote(record));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toMatch(message);
    };

    it("takes a quote as it was returned, with no encoding between", () => {
        expect(unwrapOk(recordedQuote(PSM_QUOTE))).toEqual(PSM_QUOTE);
        expect(unwrapOk(recordedQuote(NATIVE_QUOTE))).toEqual(NATIVE_QUOTE);
    });

    it("refuses a value that is not an object", () => {
        for (const record of [undefined, null, "quote", 7]) {
            refused(record, /a recorded quote must be an object/);
        }
    });

    it("refuses a record that misses any one part, naming it", () => {
        refused(
            without(PSM_QUOTE, "target"),
            /quote whose target is not an amount .*: 'undefined'/,
        );
        refused(
            without(PSM_QUOTE, "slippageBps"),
            /quote whose slippageBps is not an amount .*: 'undefined'/,
        );
        refused(without(PSM_QUOTE, "route"), /a recorded route must be an object/);
        refused(without(PSM_QUOTE, "sizing"), /a recorded sizing must be an object/);
    });

    it("wants the target and the slippage as bigints not below zero", () => {
        for (const field of ["target", "slippageBps"]) {
            for (const value of [-1n, 5, "5", null, { $bigint: "-1" }]) {
                refused(
                    { ...PSM_QUOTE, [field]: value },
                    new RegExp(`quote whose ${field} is not`),
                );
            }
        }
    });

    it("refuses a route or a sizing its own reader refuses, with that reader's reason", () => {
        refused(
            { ...PSM_QUOTE, route: { tier: "teleport" } },
            /unknown conversion tier 'teleport'/,
        );
        refused(
            { ...PSM_QUOTE, route: without(PSM_QUOTE.route, "feeRate") },
            /psm route without a Permill fee rate/,
        );
        refused(
            { ...PSM_QUOTE, sizing: without(ASSET_SIZING, "heldBack") },
            /sizing whose heldBack is not an amount/,
        );
    });

    it("refuses a quote saved with a replacer that flattens its bigints", () => {
        refused(flattened(PSM_QUOTE, String), /quote whose target is not an amount/);
        refused(flattened(NATIVE_QUOTE, Number), /quote whose target is not an amount/);
    });

    it("leaves out a field a quote does not have", () => {
        expect(unwrapOk(recordedQuote({ ...NATIVE_QUOTE, asset: "DOT" }))).toEqual(NATIVE_QUOTE);
    });
});

/** A run's state part of the way, with a submit owed an answer in its tick state. */
const MID_CONVERSION: FundingRunState = {
    tick: MID_RUN,
    workedMs: 42_500.5,
    lastTickAt: 1_700_000_060_000,
    waitingOnPrice: true,
};

describe("encodeRunState", () => {
    it("writes a state JSON takes, and recordedRunState reads the same state back", () => {
        expect(() => JSON.stringify(MID_CONVERSION)).toThrow();
        for (const state of [MID_CONVERSION, freshFundingRunState()]) {
            expect(unwrapOk(recordedRunState(throughJson(encodeRunState(state))))).toEqual(state);
        }
    });

    it("writes its tick state as that state's own saved form, and the rest as it is", () => {
        expect(encodeRunState(MID_CONVERSION)).toEqual({
            ...MID_CONVERSION,
            tick: encodeTickState(MID_RUN),
        });
    });
});

describe("recordedRunState", () => {
    const refused = (record: unknown, message: RegExp) => {
        const error = unwrapErr(recordedRunState(record));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toMatch(message);
    };

    it("takes a state as a run left it, with no encoding between", () => {
        expect(unwrapOk(recordedRunState(MID_CONVERSION))).toEqual(MID_CONVERSION);
    });

    it("refuses a value that is not an object", () => {
        for (const record of [undefined, null, "state", 7]) {
            refused(record, /a recorded run state must be an object/);
        }
    });

    it("refuses a record that misses any one part, naming it", () => {
        refused(without(MID_CONVERSION, "tick"), /a recorded tick state must be an object/);
        for (const field of ["workedMs", "lastTickAt", "waitingOnPrice"]) {
            refused(
                without(MID_CONVERSION, field),
                new RegExp(`run state whose ${field} is not .*: 'undefined'`),
            );
        }
    });

    it("refuses a tick state its own reader refuses, with that reader's reason", () => {
        refused(
            { ...MID_CONVERSION, tick: without(MID_RUN, "nonceAtSubmit") },
            /tick state whose nonceAtSubmit is not a whole number not below zero or null/,
        );
    });

    it("takes in each field the kind of value a run writes there, and no other", () => {
        // A time may be a fraction, as a caller's clock gives it.
        const times = [0, 42_500.5];
        const takes: Record<string, readonly unknown[]> = {
            workedMs: times,
            lastTickAt: [...times, null],
            waitingOnPrice: [true, false],
        };
        const offered = [
            ...times,
            -1,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            null,
            true,
            false,
            9n,
            "7",
        ];
        for (const [field, taken] of Object.entries(takes)) {
            for (const value of offered) {
                expect([
                    field,
                    value,
                    recordedRunState({ ...MID_CONVERSION, [field]: value }).ok,
                ]).toEqual([field, value, taken.includes(value)]);
            }
        }
    });

    it("leaves out a field a run's state does not have", () => {
        expect(unwrapOk(recordedRunState({ ...MID_CONVERSION, step: "convert" }))).toEqual(
            MID_CONVERSION,
        );
    });
});
