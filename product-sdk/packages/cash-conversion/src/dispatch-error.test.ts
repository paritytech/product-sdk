// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { describeDispatchError, psmRefusalKind } from "./dispatch-error.js";

const psmError = (variant: string) => ({
    type: "Module",
    value: { type: "Psm", value: { type: variant } },
});

describe("psmRefusalKind", () => {
    it("tells a pair short of room apart from a paused one and from a swap it will not serve", () => {
        expect(psmRefusalKind(psmError("InsufficientReserve"))).toBe("capacity");
        expect(psmRefusalKind(psmError("AllSwapsStopped"))).toBe("unavailable");
        expect(psmRefusalKind(psmError("FeeTooHigh"))).toBe("will-not-serve");
        expect(psmRefusalKind(psmError("PsmNotFound"))).toBeNull();
        expect(
            psmRefusalKind({
                type: "Module",
                value: { type: "Assets", value: { type: "BalanceLow" } },
            }),
        ).toBeNull();
    });
});

describe("describeDispatchError", () => {
    it("names the failed instruction of an execute, numbering repeats so the second exchange reads apart", () => {
        const execArgs = {
            message: {
                type: "V5",
                value: [
                    { type: "WithdrawAsset" },
                    { type: "ExchangeAsset" },
                    { type: "ExchangeAsset" },
                    { type: "DepositAsset" },
                ],
            },
        };
        const incomplete = {
            type: "Module",
            value: {
                type: "PolkadotXcm",
                value: {
                    type: "LocalExecutionIncompleteWithError",
                    value: { index: 2, error: { type: "TooExpensive" } },
                },
            },
        };
        expect(describeDispatchError(incomplete, execArgs)).toBe(
            "ExchangeAsset #2 failed with TooExpensive",
        );
        expect(describeDispatchError(incomplete)).toBe("instruction #2 failed with TooExpensive");
        expect(describeDispatchError(psmError("FeeTooHigh"))).toBe("Psm.FeeTooHigh");
        expect(describeDispatchError({ type: "BadOrigin" })).toBe("BadOrigin");
        expect(describeDispatchError(undefined)).toBe("dispatch error unavailable");
        expect(describeDispatchError({ code: 7 })).toBe("unrecognised dispatch error");
    });
});
