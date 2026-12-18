// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The transfer rule's truth table over fake chains: each fake lists or omits TrustedQueryApi in
// its runtime version and answers the two trust questions.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it } from "vitest";
import { type UnsafeApiSource, chooseCashTransfer } from "./cash-transfer.js";
import { CashConversionError, NoCashTransferError } from "./errors.js";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";

const TRUSTED_QUERY_API = ["0x2609be83ac4468dc", 1];
const OTHER_API = ["0xdd718d5cc53262d4", 1];

const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1000 },
            { role: "People", genesisHash: "0xb", paraId: 1004 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: 7873 }],
        coinage: { chain: "People", instance: 0 },
    }),
);

/**
 * A chain that answers the trust questions as told, cannot answer when `answers` is false, or
 * fails every question with the `failure` variant.
 */
function chain(opts: {
    answers: boolean;
    teleport?: boolean;
    reserve?: boolean;
    failure?: string;
}) {
    const asked: Array<[string, unknown, unknown]> = [];
    const answer =
        (question: string, value: boolean | undefined) =>
        async (asset: unknown, location: unknown) => {
            asked.push([question, asset, location]);
            if (opts.failure !== undefined) {
                return { success: false, value: { type: opts.failure } };
            }
            return { success: true, value };
        };
    const api = {
        constants: {
            System: {
                Version: async () => ({
                    apis: opts.answers ? [OTHER_API, TRUSTED_QUERY_API] : [OTHER_API],
                }),
            },
        },
        apis: {
            TrustedQueryApi: {
                is_trusted_teleporter: answer("teleporter", opts.teleport),
                is_trusted_reserve: answer("reserve", opts.reserve),
            },
        },
    };
    const client: UnsafeApiSource = { getUnsafeApi: () => api };
    return { client, asked };
}

const choose = (assetHub: UnsafeApiSource, people: UnsafeApiSource) =>
    chooseCashTransfer({ raw: { assetHub, individuality: people } }, NETWORK);

describe("chooseCashTransfer", () => {
    it("fails, naming the variant, when a trust query itself fails rather than answering no", async () => {
        const error = unwrapErr(
            await choose(
                chain({ answers: true, failure: "VersionedLocationConversionFailed" }).client,
                chain({ answers: true, reserve: true }).client,
            ),
        );
        expect(isErrorOf(error, NoCashTransferError)).toBe(false);
        expect(error.message).toBe("TrustedQueryApi failed: VersionedLocationConversionFailed");
    });

    it("teleports when Asset Hub trusts the teleport and People cannot answer", async () => {
        const assetHub = chain({ answers: true, teleport: true });
        const transfer = await choose(assetHub.client, chain({ answers: false }).client);
        expect(unwrapOk(transfer)).toBe("teleport");
        expect(assetHub.asked).toStrictEqual([
            [
                "teleporter",
                {
                    type: "V5",
                    value: { id: NETWORK.cash.location, fun: { type: "Fungible", value: 1n } },
                },
                {
                    type: "V5",
                    value: {
                        parents: 1,
                        interior: { type: "X1", value: { type: "Parachain", value: 1004 } },
                    },
                },
            ],
        ]);
    });

    it("reserve transfers, unasked, when Asset Hub does not trust the teleport and People cannot answer", async () => {
        const assetHub = chain({ answers: true, teleport: false });
        const people = chain({ answers: false });
        const transfer = await choose(assetHub.client, people.client);
        expect(unwrapOk(transfer)).toBe("reserve");
        expect(people.asked).toStrictEqual([]);
    });

    it("reserve transfers when neither trusts the teleport and People takes Asset Hub as reserve", async () => {
        const people = chain({ answers: true, teleport: false, reserve: true });
        const transfer = await choose(
            chain({ answers: true, teleport: false }).client,
            people.client,
        );
        expect(unwrapOk(transfer)).toBe("reserve");
        expect(people.asked).toStrictEqual([
            [
                "reserve",
                {
                    type: "V5",
                    value: {
                        id: NETWORK.cash.locationOnPeople,
                        fun: { type: "Fungible", value: 1n },
                    },
                },
                {
                    type: "V5",
                    value: {
                        parents: 1,
                        interior: { type: "X1", value: { type: "Parachain", value: 1000 } },
                    },
                },
            ],
        ]);
    });

    it("teleports when both chains trust the teleport", async () => {
        const transfer = await choose(
            chain({ answers: true, teleport: true }).client,
            chain({ answers: true, teleport: true, reserve: false }).client,
        );
        expect(unwrapOk(transfer)).toBe("teleport");
    });

    it("refuses when nothing is trusted", async () => {
        const error = unwrapErr(
            await choose(
                chain({ answers: true, teleport: false }).client,
                chain({ answers: true, teleport: false, reserve: false }).client,
            ),
        );
        expect(isErrorOf(error, NoCashTransferError)).toBe(true);
    });

    it("fails when Asset Hub cannot answer", async () => {
        const error = unwrapErr(
            await choose(
                chain({ answers: false }).client,
                chain({ answers: true, teleport: true, reserve: true }).client,
            ),
        );
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(isErrorOf(error, NoCashTransferError)).toBe(false);
        expect(error.message).toBe("Asset Hub's runtime does not implement TrustedQueryApi");
    });
});
