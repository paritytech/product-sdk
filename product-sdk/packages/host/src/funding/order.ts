// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The core's ordering of a session's reports, so a session can tell a report
 * the core already has from one it refuses.
 *
 * Mirrors `FundingUpdate::rank` and `FundingSession::follows` in the core's
 * `host_logic/funding.rs`. The fake core in `@parity/product-sdk-host/testing`
 * follows the same rules.
 *
 * @module
 */
import type { FundingDirection, FundingUpdate } from "@parity/truapi";

/**
 * The name of `update`'s step: the inner tag of an inbound or outbound step
 * (`"Crediting"`, `"Payout"`, …), otherwise its own tag (`"Failed"`,
 * `"Details"`, `"Progress"`).
 */
export function updateName(update: FundingUpdate): string {
    return update.tag === "In" || update.tag === "Out" ? update.value.tag : update.tag;
}

/**
 * Where `update` ranks among a session's steps: a later step ranks higher,
 * and a top-up or payment request ranks where funds start moving. `Deposit`,
 * `Details`, `Progress` and what follows a withdrawal's release have no place
 * in the order.
 */
export function updateRank(update: FundingUpdate): number | undefined {
    switch (update.tag) {
        case "In":
            switch (update.value.tag) {
                case "AwaitingPayment":
                    return 0;
                case "PaymentReceived":
                    return update.value.value.finalized ? 2 : 1;
                case "Converting":
                    return 3;
                case "Crediting":
                    return 4;
                case "Delivered":
                    return 5;
                default:
                    return undefined;
            }
        case "Out":
            return update.value.tag === "Collecting" ? 4 : undefined;
        case "Failed":
            return 6;
        default:
            return undefined;
    }
}

/** Updates an outbound session reports once it is released, about paying the user out. */
export function isAfterRelease(update: FundingUpdate): boolean {
    return update.tag === "Out" && update.value.tag !== "Collecting";
}

/** The top-up or payment request id `update` names, with its amount, if any. */
export function namedFunds(update: FundingUpdate): { id: string; amount: bigint } | undefined {
    if (update.tag === "In" && update.value.tag === "Crediting") {
        return { id: update.value.value.topUpId, amount: update.value.value.amount };
    }
    if (update.tag === "Out" && update.value.tag === "Collecting") {
        return { id: update.value.value.paymentId, amount: update.value.value.amount };
    }
    if (update.tag === "Out" && update.value.tag === "Refunding") {
        return { id: update.value.value.topUpId, amount: update.value.value.amount };
    }
    return undefined;
}

/**
 * Whether the core already holds `update`, given the last ranked step it
 * has: a ranked step at or below it, except another top-up, which may follow
 * one. The core would refuse such a report as `OutOfOrder`. Updates about a
 * released withdrawal's payout are outside the order, so never held by rank.
 */
export function coreHas(lastStep: FundingUpdate | undefined, update: FundingUpdate): boolean {
    if (isAfterRelease(update)) return false;
    const rank = updateRank(update);
    const last = lastStep === undefined ? undefined : updateRank(lastStep);
    if (rank === undefined || last === undefined) return false;
    if (update.tag === "In" && update.value.tag === "Crediting") return false;
    return rank <= last;
}

/** Whether `update` is a step of a session moving value in `direction`. */
export function fitsDirection(update: FundingUpdate, direction: FundingDirection): boolean {
    if (update.tag === "In") return direction === "In";
    if (update.tag === "Out") return direction === "Out";
    return true;
}

if (import.meta.vitest) {
    const { test, expect } = import.meta.vitest;

    const awaiting: FundingUpdate = { tag: "In", value: { tag: "AwaitingPayment" } };
    const received = (finalized: boolean): FundingUpdate => ({
        tag: "In",
        value: { tag: "PaymentReceived", value: { finalized } },
    });

    test("a step at or below the last one is already held", () => {
        expect(coreHas(received(true), awaiting)).toBe(true);
        expect(coreHas(awaiting, received(true))).toBe(false);
        expect(coreHas(received(true), received(true))).toBe(true);
        expect(coreHas(received(true), received(false))).toBe(true);
        expect(coreHas(undefined, awaiting)).toBe(false);
    });

    test("another top-up may follow a top-up", () => {
        const crediting: FundingUpdate = {
            tag: "In",
            value: { tag: "Crediting", value: { topUpId: "0x01", amount: 1n } },
        };
        expect(coreHas(crediting, crediting)).toBe(false);
    });

    test("unranked updates are never held by rank", () => {
        const delivered: FundingUpdate = { tag: "In", value: { tag: "Delivered" } };
        expect(coreHas(delivered, { tag: "Details", value: {} })).toBe(false);
        expect(
            coreHas(delivered, {
                tag: "Progress",
                value: { detail: { fact: { tag: "Checked" } } },
            }),
        ).toBe(false);
    });

    test("a withdrawal's steps after release are outside the order", () => {
        const collecting: FundingUpdate = {
            tag: "Out",
            value: { tag: "Collecting", value: { paymentId: "0x01", amount: 1n } },
        };
        const converting: FundingUpdate = { tag: "Out", value: { tag: "Converting" } };
        expect(isAfterRelease(collecting)).toBe(false);
        expect(isAfterRelease(converting)).toBe(true);
        expect(coreHas(collecting, converting)).toBe(false);
        expect(coreHas(collecting, collecting)).toBe(true);
    });

    test("names the inner step of an inbound or outbound update", () => {
        expect(updateName(awaiting)).toBe("AwaitingPayment");
        expect(updateName({ tag: "Failed", value: { reason: { tag: "Expired" } } })).toBe("Failed");
    });
}
