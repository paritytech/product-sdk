// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// Reads on People poll the best block unless told otherwise: a verdict must not rest on a block
// the chain can still discard, so the pipeline asks for the finalized one where it matters.

import { unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import { assetHubLocalFromSibling } from "./asset.js";
import { type PeopleBalanceReads, peopleAssetBalance, peopleNativeBalance } from "./people.js";

const CASH = assetHubLocalFromSibling(1500, 50000413);

function fakePeople(balances: { free?: bigint; cash?: bigint } = {}) {
    const readOptions: unknown[] = [];
    const api: PeopleBalanceReads = {
        query: {
            System: {
                Account: {
                    getValue: async (_who, options) => {
                        readOptions.push(options);
                        return { data: { free: balances.free ?? 0n } };
                    },
                },
            },
            Assets: {
                Account: {
                    getValue: async (asset, _who, options) => {
                        expect(asset).toStrictEqual(CASH);
                        readOptions.push(options);
                        return balances.cash === undefined ? undefined : { balance: balances.cash };
                    },
                },
            },
        },
    };
    return { api, readOptions };
}

describe("balances on People", () => {
    it("reads the CASH holding under its Asset Hub location, 0n when there is none", async () => {
        expect(unwrapOk(await peopleAssetBalance(fakePeople({ cash: 9n }).api, CASH, "5Eph"))).toBe(
            9n,
        );
        expect(unwrapOk(await peopleAssetBalance(fakePeople().api, CASH, "5Eph"))).toBe(0n);
    });

    it("reads the free native balance", async () => {
        expect(unwrapOk(await peopleNativeBalance(fakePeople({ free: 7n }).api, "5Eph"))).toBe(7n);
    });

    it("polls the best block by default and honours an explicit finalized read", async () => {
        const { api, readOptions } = fakePeople({ free: 5n, cash: 7n });
        await peopleNativeBalance(api, "5Eph");
        await peopleAssetBalance(api, CASH, "5Eph");
        await peopleNativeBalance(api, "5Eph", {});
        await peopleAssetBalance(api, CASH, "5Eph", { at: "finalized" });
        expect(readOptions).toStrictEqual([
            { at: "best" },
            { at: "best" },
            { at: "best" },
            { at: "finalized" },
        ]);
    });

    it("returns a read that did not answer on the error channel", async () => {
        const { api } = fakePeople();
        api.query.System.Account.getValue = async () => {
            throw new Error("socket closed");
        };
        expect(unwrapErr(await peopleNativeBalance(api, "5Eph")).message).toBe("socket closed");
    });
});
