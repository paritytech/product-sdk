// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// A bounded read answers as the read does while it answers in time, and fails by name when it
// does not, so a transport that went silent cannot hold a worker's loop.

import { isErrorOf } from "@parity/result";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bounded } from "./bounded.js";
import { CashConversionError } from "./errors.js";

describe("bounded", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("answers as the work does, and leaves no timer behind", async () => {
        await expect(bounded(Promise.resolve(7n), 1_000, "balance read")).resolves.toBe(7n);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("fails as the work does, with the work's own error", async () => {
        const cause = new Error("socket closed");
        await expect(bounded(Promise.reject(cause), 1_000, "balance read")).rejects.toBe(cause);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("fails with an error even where the work rejected with something else, which it carries", async () => {
        const cause = { code: 1006 };
        const error = await bounded(Promise.reject(cause), 1_000, "balance read").catch(
            (thrown: unknown) => thrown,
        );
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect((error as Error).cause).toBe(cause);
    });

    it("fails by name once the bound has passed without an answer, and not a moment before", async () => {
        const silent = new Promise<bigint>(() => {});
        let outcome: unknown = "pending";
        bounded(silent, 20_000, "balance read").catch((error: unknown) => {
            outcome = error;
        });
        await vi.advanceTimersByTimeAsync(19_999);
        expect(outcome).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        expect(isErrorOf(outcome, CashConversionError)).toBe(true);
        expect((outcome as Error).message).toBe("balance read timed out after 20s");
    });

    it("drops an answer that comes after the bound", async () => {
        let answer: (value: bigint) => void = () => {};
        const late = new Promise<bigint>((resolve) => {
            answer = resolve;
        });
        const outcome = bounded(late, 1_000, "balance read").catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(1_000);
        answer(7n);
        expect(isErrorOf(await outcome, CashConversionError)).toBe(true);
    });
});
