// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { asProductId } from "@parity/truapi";
import { CompatibilityLevel } from "polkadot-api";
import { describe, expect, it, vi } from "vitest";
import {
    ReputationDecodeError,
    ReputationError,
    ReputationInputError,
    ReputationUnavailableError,
} from "./errors.js";
import { HONOUR_STORAGE_VERSION_KEY } from "./honour-storage.js";
import {
    MAX_HONOUR_TALLY_READ_IDS,
    honourSubjectId,
    readHonourTallies,
    readHonourTally,
    type HonourChain,
    type HonourSubject,
    type HonourTalliesChain,
    type HonourSnapshot,
    type SubjectId,
} from "./honour.js";

const SUBJECT: SubjectId = `0x${"ab".repeat(32)}`;
const BLOCK = { hash: `0x${"12".repeat(32)}`, number: 42 };
const SNAPSHOT: HonourSnapshot = { blockHash: `0x${"34".repeat(32)}`, blockNumber: 17 };

/** A client that reads `Honour.Tally` typed only, without `getUnsafeApi`. */
function fakeChain(score: unknown = undefined, scores: unknown[] = []) {
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getValue = vi.fn(async () => score);
    const getValues = vi.fn(async () => scores);
    const chain: HonourChain & HonourTalliesChain = {
        individuality: { query: { Honour: { Tally: { getValue, getValues } } } },
        raw: { individuality: { getFinalizedBlock } },
    };
    return { chain, getFinalizedBlock, getValue, getValues };
}

describe("honourSubjectId", () => {
    // The host computes the same id before it votes, so a product reads the
    // score of the subject its users voted on.
    it("hashes a dotNS name", () => {
        const subject: HonourSubject = { tag: "DotNs", value: asProductId("chess.dot") };
        expect(unwrapOk(honourSubjectId(subject))).toBe(
            "0x4e30d167e62d6b44fb601c5cb285de76b2226a3baa138f19633dc65fb01c24f9",
        );
    });

    it("hashes a tag", () => {
        expect(unwrapOk(honourSubjectId({ tag: "Tag", value: "rust" }))).toBe(
            "0xe642e918294489510eff9446ef8ba5283cea51d09b462ee14571d4da15126af0",
        );
    });

    it("hashes an item by scope and id", () => {
        const subject: HonourSubject = {
            tag: "Item",
            value: { scope: asProductId("market.dot"), id: "item-8f3a" },
        };
        expect(unwrapOk(honourSubjectId(subject))).toBe(
            "0x705e4a76f2b648e4e7ba7ea5529fad16f8b26646954f9e3150eafab8a442632b",
        );
    });

    it("accepts a 128-byte tag", () => {
        expect(unwrapOk(honourSubjectId({ tag: "Tag", value: "a".repeat(128) }))).toBe(
            "0x47729c9be916dff3813a6d69e8a4ce067d81cdf71f884c78dbe2d3ba235f8d69",
        );
    });

    it("accepts a tag with digits, '-' and '_'", () => {
        expect(unwrapOk(honourSubjectId({ tag: "Tag", value: "web3-rust_lang" }))).toBe(
            "0xbfe793036f6b6a8f5ad8a5120d0bbc3adf455f4fe235ec652b370b09da6953bb",
        );
    });

    it("accepts a 128-byte item id", () => {
        const subject: HonourSubject = {
            tag: "Item",
            value: { scope: asProductId("market.dot"), id: "a".repeat(128) },
        };
        expect(unwrapOk(honourSubjectId(subject))).toBe(
            "0x7d3d2c88046a50156e6e2803e4443e765e202c2aa79692c2acb2e8be9b087e6d",
        );
    });

    it("accepts an item id with '.', '_' and '/'", () => {
        const subject: HonourSubject = {
            tag: "Item",
            value: { scope: asProductId("market.dot"), id: "a.b_c/d" },
        };
        expect(unwrapOk(honourSubjectId(subject))).toBe(
            "0xb60de46ac9331dc7073fd82717ffbefc3c3c7bf999a46a02f8d96cac756737fa",
        );
    });

    it.each(["Rust", "rust.lang", "rust/lang", "", "a".repeat(129)])(
        "rejects the tag %j",
        (tag) => {
            const error = unwrapErr(honourSubjectId({ tag: "Tag", value: tag }));
            expect(error).toBeInstanceOf(ReputationInputError);
            expect(error.message).toBe(
                `Honour tag must be 1 to 128 bytes of a-z, 0-9, -, _: ${JSON.stringify(tag)}`,
            );
        },
    );

    it.each(["Item-8f3a", "item 8f3a", "", "a".repeat(129)])("rejects the item id %j", (id) => {
        const subject: HonourSubject = {
            tag: "Item",
            value: { scope: asProductId("market.dot"), id },
        };
        const error = unwrapErr(honourSubjectId(subject));
        expect(error).toBeInstanceOf(ReputationInputError);
        expect(error.message).toBe(
            `Honour item id must be 1 to 128 bytes of a-z, 0-9, -, ., _, /: ${JSON.stringify(id)}`,
        );
    });

    it("rejects a subject kind it does not know", () => {
        const person = { tag: "Person", value: "alice.dot" } as unknown as HonourSubject;
        expect(unwrapErr(honourSubjectId(person))).toBeInstanceOf(ReputationInputError);
    });
});

describe("readHonourTallies", () => {
    const OTHER: SubjectId = `0x${"cd".repeat(32)}`;

    // A page of subjects costs one storage request, not one per subject.
    it("reads every subject at one block in one request, in order", async () => {
        const { chain, getFinalizedBlock, getValue, getValues } = fakeChain(undefined, [
            3,
            undefined,
        ]);
        const at = { blockHash: BLOCK.hash, blockNumber: BLOCK.number };
        expect(unwrapOk(await readHonourTallies(chain, [SUBJECT, OTHER]))).toEqual([
            { subjectId: SUBJECT, score: 3, hasStoredTally: true, at },
            { subjectId: OTHER, score: -1, hasStoredTally: false, at },
        ]);
        expect(getFinalizedBlock).toHaveBeenCalledOnce();
        expect(getValues).toHaveBeenCalledExactlyOnceWith([[SUBJECT], [OTHER]], {
            at: BLOCK.hash,
            signal: undefined,
        });
        expect(getValue).not.toHaveBeenCalled();
    });

    it("answers no subjects without reading the chain", async () => {
        const { chain, getFinalizedBlock, getValues } = fakeChain();
        expect(unwrapOk(await readHonourTallies(chain, []))).toEqual([]);
        expect(getFinalizedBlock).not.toHaveBeenCalled();
        expect(getValues).not.toHaveBeenCalled();
    });

    it("rejects an answer that does not cover every subject", async () => {
        const { chain } = fakeChain(undefined, [3]);
        expect(unwrapErr(await readHonourTallies(chain, [SUBJECT, OTHER]))).toBeInstanceOf(
            ReputationDecodeError,
        );
    });

    it.each([
        [[SUBJECT, "0x12" as SubjectId]],
        [Array(MAX_HONOUR_TALLY_READ_IDS + 1).fill(SUBJECT)],
        [SUBJECT as unknown as SubjectId[]],
    ])("rejects invalid subject IDs before any read: %#", async (subjectIds) => {
        const { chain, getFinalizedBlock, getValues } = fakeChain();
        expect(unwrapErr(await readHonourTallies(chain, subjectIds))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(getFinalizedBlock).not.toHaveBeenCalled();
        expect(getValues).not.toHaveBeenCalled();
    });

    it("reads the most subject IDs one call takes", async () => {
        const subjectIds = Array<SubjectId>(MAX_HONOUR_TALLY_READ_IDS).fill(SUBJECT);
        const { chain } = fakeChain(undefined, Array(MAX_HONOUR_TALLY_READ_IDS).fill(1));
        expect(unwrapOk(await readHonourTallies(chain, subjectIds))).toHaveLength(
            MAX_HONOUR_TALLY_READ_IDS,
        );
    });
});

describe("readHonourTally", () => {
    it("reports the pallet default without inventing a storage entry", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        const result = unwrapOk(await readHonourTally(chain, SUBJECT));
        expect(result).toEqual({
            subjectId: SUBJECT,
            score: -1,
            hasStoredTally: false,
            at: { blockHash: BLOCK.hash, blockNumber: BLOCK.number },
        });
        expect(getFinalizedBlock).toHaveBeenCalledOnce();
        expect(getValue).toHaveBeenCalledExactlyOnceWith(SUBJECT, {
            at: BLOCK.hash,
            signal: undefined,
        });
    });

    it.each([0, -1, -2, 3, -2_147_483_648, 2_147_483_647])(
        "preserves a stored signed 32-bit tally: %s",
        async (score) => {
            const result = unwrapOk(await readHonourTally(fakeChain(score).chain, SUBJECT));
            expect(result.score).toBe(score);
            expect(result.hasStoredTally).toBe(true);
        },
    );

    it("uses a supplied snapshot without fetching another block", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain(2);
        const signal = new AbortController().signal;
        const result = unwrapOk(await readHonourTally(chain, SUBJECT, { at: SNAPSHOT, signal }));
        expect(result.at).toEqual(SNAPSHOT);
        expect(result.at).not.toBe(SNAPSHOT);
        expect(getFinalizedBlock).not.toHaveBeenCalled();
        expect(getValue).toHaveBeenCalledExactlyOnceWith(SUBJECT, {
            at: SNAPSHOT.blockHash,
            signal,
        });
    });

    it.each(["0x12", `0x${"ab".repeat(33)}`, `0x${"zz".repeat(32)}`, "", null, 3])(
        "rejects an invalid Subject ID before any read: %s",
        async (subjectId) => {
            const { chain, getFinalizedBlock, getValue } = fakeChain();
            expect(unwrapErr(await readHonourTally(chain, subjectId as SubjectId))).toBeInstanceOf(
                ReputationInputError,
            );
            expect(getFinalizedBlock).not.toHaveBeenCalled();
            expect(getValue).not.toHaveBeenCalled();
        },
    );

    it.each([null, "best", {}, { ...SNAPSHOT, blockNumber: -1 }, { ...SNAPSHOT, blockHash: "0x" }])(
        "rejects an invalid explicit snapshot: %s",
        async (snapshot) => {
            const { chain, getFinalizedBlock, getValue } = fakeChain();
            expect(
                unwrapErr(
                    await readHonourTally(chain, SUBJECT, { at: snapshot as HonourSnapshot }),
                ),
            ).toBeInstanceOf(ReputationInputError);
            expect(getFinalizedBlock).not.toHaveBeenCalled();
            expect(getValue).not.toHaveBeenCalled();
        },
    );

    it.each([
        null,
        "1",
        1n,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        1.5,
        -2_147_483_649,
        2_147_483_648,
    ])("rejects an invalid chain tally: %s", async (score) => {
        expect(unwrapErr(await readHonourTally(fakeChain(score).chain, SUBJECT))).toBeInstanceOf(
            ReputationDecodeError,
        );
    });

    it("rejects invalid finalized block data before reading storage", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        getFinalizedBlock.mockResolvedValue({ ...BLOCK, number: Number.NaN });
        expect(unwrapErr(await readHonourTally(chain, SUBJECT))).toBeInstanceOf(
            ReputationDecodeError,
        );
        expect(getValue).not.toHaveBeenCalled();
    });

    it("returns a block lookup failure with its original cause", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        const cause = new Error("Node unavailable");
        getFinalizedBlock.mockRejectedValue(cause);
        const error = unwrapErr(await readHonourTally(chain, SUBJECT));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error.cause).toBe(cause);
        expect(getValue).not.toHaveBeenCalled();
    });

    it("returns a storage failure with its original cause", async () => {
        const { chain, getValue } = fakeChain();
        const cause = new Error("Block unavailable");
        getValue.mockRejectedValue(cause);
        expect(unwrapErr(await readHonourTally(chain, SUBJECT)).cause).toBe(cause);
    });

    it("rejects an aborted call before any read", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        const controller = new AbortController();
        controller.abort(new Error("Cancelled"));
        expect(
            unwrapErr(await readHonourTally(chain, SUBJECT, { signal: controller.signal })).cause,
        ).toBe(controller.signal.reason);
        expect(getFinalizedBlock).not.toHaveBeenCalled();
        expect(getValue).not.toHaveBeenCalled();
    });

    it("stops waiting for a block when the caller aborts", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        getFinalizedBlock.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        const pending = readHonourTally(chain, SUBJECT, { signal: controller.signal });
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
        expect(getValue).not.toHaveBeenCalled();
        expect(removed).toHaveBeenCalledOnce();
    });

    it("removes the listener when the source aborts before the listener is added", async () => {
        const { chain, getFinalizedBlock, getValue } = fakeChain();
        const controller = new AbortController();
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        getFinalizedBlock.mockImplementation(() => {
            controller.abort(new Error("Cancelled"));
            return new Promise(() => {});
        });
        expect(
            unwrapErr(await readHonourTally(chain, SUBJECT, { signal: controller.signal })).cause,
        ).toBe(controller.signal.reason);
        expect(getValue).not.toHaveBeenCalled();
        expect(removed).toHaveBeenCalledOnce();
    });

    it("stops waiting for storage when the caller aborts", async () => {
        const { chain, getValue } = fakeChain();
        getValue.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const pending = readHonourTally(chain, SUBJECT, {
            at: SNAPSHOT,
            signal: controller.signal,
        });
        expect(getValue).toHaveBeenCalledOnce();
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
    });

    it("removes abort listeners after successful reads", async () => {
        const signal = new AbortController().signal;
        const added = vi.spyOn(signal, "addEventListener");
        const removed = vi.spyOn(signal, "removeEventListener");
        unwrapOk(await readHonourTally(fakeChain(2).chain, SUBJECT, { signal }));
        expect(added).toHaveBeenCalledTimes(2);
        expect(removed).toHaveBeenCalledTimes(2);
    });
});

/**
 * A chain client whose raw client reads untyped, as a polkadot-api client
 * does. Its typed api still lists `Honour.Tally`, as descriptors generated
 * before a runtime upgrade do.
 */
function untypedChain({
    entries,
    tallies = [],
    counts = [],
    version = "0x0200",
}: {
    entries: string[];
    tallies?: unknown[];
    counts?: unknown[];
    version?: string | null;
}) {
    const query: Record<string, Record<string, { isCompatible: () => boolean }>> = {};
    for (const name of entries) {
        const [pallet, entry] = name.split(".");
        query[pallet] ??= {};
        // Untyped, an entry the runtime has rates Partial at best.
        query[pallet][entry] = {
            isCompatible: (from = CompatibilityLevel.BackwardsCompatible) =>
                CompatibilityLevel.Partial >= from,
        };
    }
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getStaticApis = vi.fn(async () => ({ compat: { query } }));
    const getTallies = vi.fn(async () => tallies);
    const getCounts = vi.fn(async () => counts);
    const rawQuery = vi.fn(async () => version);
    const typedGetValue = vi.fn(async () => 7);
    const typedGetValues = vi.fn(async () => [7]);
    const chain: HonourChain & HonourTalliesChain = {
        individuality: {
            query: { Honour: { Tally: { getValue: typedGetValue, getValues: typedGetValues } } },
        },
        raw: {
            individuality: {
                getFinalizedBlock,
                getUnsafeApi: () => ({
                    getStaticApis,
                    query: {
                        Honour: {
                            Tally: { getValues: getTallies },
                            Counts: { getValues: getCounts },
                        },
                    },
                }),
                rawQuery,
            },
        },
    };
    return { chain, getStaticApis, getTallies, getCounts, rawQuery, typedGetValue, typedGetValues };
}

describe("score reads across runtime upgrades", () => {
    const OTHER: SubjectId = `0x${"cd".repeat(32)}`;
    const AT = { blockHash: BLOCK.hash, blockNumber: BLOCK.number };
    const READ_AT = { at: BLOCK.hash, signal: undefined };

    it("reads Tally untyped on a runtime that keeps it, in one request", async () => {
        const fake = untypedChain({ entries: ["Honour.Tally"], tallies: [3, undefined] });
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT, OTHER]))).toEqual([
            { subjectId: SUBJECT, score: 3, hasStoredTally: true, at: AT },
            { subjectId: OTHER, score: -1, hasStoredTally: false, at: AT },
        ]);
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[SUBJECT], [OTHER]], READ_AT);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
        expect(fake.typedGetValues).not.toHaveBeenCalled();
    });

    // individuality-community#299 drops Tally and derives the score from Counts.
    it("derives the scores from Counts on a runtime without Tally", async () => {
        const fake = untypedChain({
            entries: ["Honour.Counts"],
            counts: [{ up: 3, down: 1 }, undefined],
        });
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT, OTHER]))).toEqual([
            { subjectId: SUBJECT, score: 1, hasStoredTally: true, at: AT },
            { subjectId: OTHER, score: -1, hasStoredTally: false, at: AT },
        ]);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[SUBJECT], [OTHER]], READ_AT);
        expect(fake.rawQuery).toHaveBeenCalledExactlyOnceWith(HONOUR_STORAGE_VERSION_KEY, READ_AT);
        expect(fake.getTallies).not.toHaveBeenCalled();
        expect(fake.typedGetValues).not.toHaveBeenCalled();
    });

    it("reads one subject's derived score", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"], counts: [{ up: 0, down: 2 }] });
        expect(unwrapOk(await readHonourTally(fake.chain, SUBJECT))).toEqual({
            subjectId: SUBJECT,
            score: -3,
            hasStoredTally: true,
            at: AT,
        });
        expect(fake.typedGetValue).not.toHaveBeenCalled();
    });

    it("saturates a derived score at the i32 bounds", async () => {
        const fake = untypedChain({
            entries: ["Honour.Counts"],
            counts: [
                { up: 0, down: 4_294_967_295 },
                { up: 4_294_967_295, down: 0 },
            ],
        });
        const read = unwrapOk(await readHonourTallies(fake.chain, [SUBJECT, OTHER]));
        expect(read.map((tally) => tally.score)).toEqual([-2_147_483_648, 2_147_483_647]);
    });

    it.each([["0x0100"], [null]])(
        "fails as unavailable while pallet-honour counts the votes (storage version %j)",
        async (version) => {
            const fake = untypedChain({
                entries: ["Honour.Counts"],
                counts: [{ up: 1, down: 0 }],
                version,
            });
            const error = unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]));
            expect(error).toBeInstanceOf(ReputationUnavailableError);
            expect(error).toBeInstanceOf(ReputationError);
            expect(unwrapErr(await readHonourTally(fake.chain, SUBJECT))).toBeInstanceOf(
                ReputationUnavailableError,
            );
        },
    );

    it("fails on a runtime without Honour scores", async () => {
        const fake = untypedChain({ entries: [] });
        const error = unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error).not.toBeInstanceOf(ReputationUnavailableError);
    });

    it("answers no subjects without reading the chain", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"] });
        expect(unwrapOk(await readHonourTallies(fake.chain, []))).toEqual([]);
        expect(fake.getStaticApis).not.toHaveBeenCalled();
        expect(fake.getCounts).not.toHaveBeenCalled();
    });

    it("reads at a given snapshot", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"], counts: [undefined] });
        const signal = new AbortController().signal;
        const read = unwrapOk(await readHonourTally(fake.chain, SUBJECT, { at: SNAPSHOT, signal }));
        expect(read.at).toEqual(SNAPSHOT);
        const at = { at: SNAPSHOT.blockHash, signal };
        expect(fake.getStaticApis).toHaveBeenCalledExactlyOnceWith(at);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[SUBJECT]], at);
        expect(fake.rawQuery).toHaveBeenCalledExactlyOnceWith(HONOUR_STORAGE_VERSION_KEY, at);
    });

    // A client built for an earlier release may lack rawQuery: it keeps the typed path.
    it("reads typed from a client without rawQuery", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"] });
        const { rawQuery: _, ...client } = fake.chain.raw.individuality as unknown as Record<
            string,
            unknown
        >;
        const chain = { ...fake.chain, raw: { individuality: client } } as unknown as HonourChain;
        expect(unwrapOk(await readHonourTally(chain, SUBJECT)).score).toBe(7);
        expect(fake.typedGetValue).toHaveBeenCalledOnce();
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });
});

describe("score reads across runtime upgrades, more states", () => {
    const READ_AT = { at: BLOCK.hash, signal: undefined };

    // Local copies ran an earlier version of #299 that kept both maps.
    it("reads Tally, not the counts, on a runtime that keeps both maps", async () => {
        const fake = untypedChain({
            entries: ["Honour.Tally", "Honour.Counts"],
            tallies: [5],
            counts: [{ up: 1, down: 0 }],
            version: "0x0100",
        });
        expect(unwrapOk(await readHonourTally(fake.chain, SUBJECT)).score).toBe(5);
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[SUBJECT]], READ_AT);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    it("fails as unavailable at storage version 0, while the migration from 0 runs first", async () => {
        const fake = untypedChain({
            entries: ["Honour.Counts"],
            counts: [undefined],
            version: "0x0000",
        });
        expect(unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]))).toBeInstanceOf(
            ReputationUnavailableError,
        );
    });

    it("derives the scores at a later storage version", async () => {
        const fake = untypedChain({
            entries: ["Honour.Counts"],
            counts: [{ up: 4, down: 0 }],
            version: "0x0300",
        });
        expect(unwrapOk(await readHonourTally(fake.chain, SUBJECT)).score).toBe(3);
    });

    it("stops waiting for the storage version when the caller aborts", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"], counts: [undefined] });
        fake.rawQuery.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const pending = readHonourTallies(fake.chain, [SUBJECT], { signal: controller.signal });
        await vi.waitFor(() => expect(fake.rawQuery).toHaveBeenCalled());
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
    });

    it("stops waiting for the metadata when the caller aborts", async () => {
        const fake = untypedChain({ entries: ["Honour.Tally"] });
        fake.getStaticApis.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const pending = readHonourTallies(fake.chain, [SUBJECT], { signal: controller.signal });
        await vi.waitFor(() => expect(fake.getStaticApis).toHaveBeenCalled());
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    // A client from another polkadot-api major may not report compatibility.
    it("falls back to the typed Tally read when the client reports no compatibility", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"] });
        fake.getStaticApis.mockResolvedValue({} as Awaited<ReturnType<typeof fake.getStaticApis>>);
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT]))[0].score).toBe(7);
        expect(fake.typedGetValues).toHaveBeenCalledOnce();
        expect(fake.getCounts).not.toHaveBeenCalled();
    });

    it("fails as an input error when the client can read neither way", async () => {
        const fake = untypedChain({ entries: ["Honour.Counts"] });
        fake.getStaticApis.mockResolvedValue({} as Awaited<ReturnType<typeof fake.getStaticApis>>);
        const { individuality: _, ...rest } = fake.chain as unknown as Record<string, unknown>;
        const chain = rest as unknown as HonourTalliesChain;
        expect(unwrapErr(await readHonourTallies(chain, [SUBJECT]))).toBeInstanceOf(
            ReputationInputError,
        );
    });
});
