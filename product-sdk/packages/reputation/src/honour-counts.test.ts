// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { CompatibilityLevel } from "polkadot-api";
import { describe, expect, it, vi } from "vitest";
import { ReputationDecodeError, ReputationInputError } from "./errors.js";
import {
    honourCountsMatchScore,
    readHonour,
    readHonourCounts,
    type HonourReadsChain,
} from "./honour-counts.js";
import { type HonourSnapshot, MAX_HONOUR_TALLY_READ_IDS, type SubjectId } from "./honour.js";

const A: SubjectId = `0x${"ab".repeat(32)}`;
const B: SubjectId = `0x${"cd".repeat(32)}`;
const BLOCK = { hash: `0x${"12".repeat(32)}`, number: 42 };
const AT: HonourSnapshot = { blockHash: BLOCK.hash, blockNumber: BLOCK.number };
const GIVEN: HonourSnapshot = { blockHash: `0x${"34".repeat(32)}`, blockNumber: 17 };

interface FakeOptions {
    scores?: unknown[];
    counts?: unknown[];
    /** Entries the runtime's metadata lists, as `Pallet.Entry`. */
    entries?: string[];
    cursor?: unknown;
    /** `System.LastRuntimeUpgrade` at the block; the runtime's own version is `VERSION`. */
    lastUpgrade?: unknown;
}

const VERSION = { spec_name: "next-people-paseo", spec_version: 3006900 };
/** A storage entry the chain does not hold; `undefined` would take the default. */
const ABSENT = Symbol("absent");

// What polkadot-api's untyped compatibility helpers answer: an entry the
// runtime has rates Partial (no bindings to compare against), an absent one
// Incompatible.
function compatOf(entries: string[]) {
    const query: Record<
        string,
        Record<string, { isCompatible: (from?: CompatibilityLevel) => boolean }>
    > = {};
    for (const name of entries) {
        const [pallet, entry] = name.split(".");
        query[pallet] ??= {};
        query[pallet][entry] = {
            isCompatible: (from = CompatibilityLevel.BackwardsCompatible) =>
                CompatibilityLevel.Partial >= from,
        };
    }
    return { query };
}

function fakeChain({
    scores = [],
    counts = [],
    entries = [
        "Honour.Tally",
        "Honour.Counts",
        "MultiBlockMigrations.Cursor",
        "System.LastRuntimeUpgrade",
    ],
    cursor = undefined,
    lastUpgrade = VERSION,
}: FakeOptions = {}) {
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getTallies = vi.fn(async () => scores);
    const getCounts = vi.fn(async () => counts);
    const getCursor = vi.fn(async () => cursor);
    const getLastUpgrade = vi.fn(async () => (lastUpgrade === ABSENT ? undefined : lastUpgrade));
    const getStaticApis = vi.fn(async () => ({
        compat: compatOf(entries),
        constants: { System: { Version: VERSION } },
    }));
    const chain: HonourReadsChain = {
        individuality: { query: { Honour: { Tally: { getValues: getTallies } } } },
        raw: {
            individuality: {
                getFinalizedBlock,
                getUnsafeApi: () => ({
                    getStaticApis,
                    query: {
                        Honour: { Counts: { getValues: getCounts } },
                        MultiBlockMigrations: { Cursor: { getValue: getCursor } },
                        System: { LastRuntimeUpgrade: { getValue: getLastUpgrade } },
                    },
                }),
            },
        },
    };
    return {
        chain,
        getFinalizedBlock,
        getTallies,
        getCounts,
        getCursor,
        getLastUpgrade,
        getStaticApis,
    };
}

describe("readHonour", () => {
    // Browse shows a score with its counts, so both must come from one state.
    it("reads scores and counts at one block, the snapshot once", async () => {
        const fake = fakeChain({ scores: [0, undefined], counts: [{ up: 1, down: 0 }, undefined] });
        expect(unwrapOk(await readHonour(fake.chain, [A, B]))).toEqual({
            at: AT,
            tallies: [
                { subjectId: A, score: 0, hasStoredTally: true },
                { subjectId: B, score: -1, hasStoredTally: false },
            ],
            counts: [
                { subjectId: A, up: 1, down: 0, hasStoredCounts: true },
                { subjectId: B, up: 0, down: 0, hasStoredCounts: false },
            ],
        });
        expect(fake.getFinalizedBlock).toHaveBeenCalledOnce();
        const at = { at: BLOCK.hash, signal: undefined };
        expect(fake.getStaticApis).toHaveBeenCalledExactlyOnceWith(at);
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[A], [B]], at);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[A], [B]], at);
        expect(fake.getCursor).toHaveBeenCalledExactlyOnceWith(at);
        expect(fake.getLastUpgrade).toHaveBeenCalledExactlyOnceWith(at);
    });

    it("reads both maps at a given snapshot without asking for the finalized block", async () => {
        const fake = fakeChain({ scores: [2], counts: [{ up: 3, down: 0 }] });
        const read = unwrapOk(await readHonour(fake.chain, [A], { at: GIVEN }));
        expect(read.at).toEqual(GIVEN);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        const at = { at: GIVEN.blockHash, signal: undefined };
        expect(fake.getStaticApis).toHaveBeenCalledWith(at);
        expect(fake.getTallies).toHaveBeenCalledWith([[A]], at);
        expect(fake.getCounts).toHaveBeenCalledWith([[A]], at);
    });

    it("keeps order and duplicates, and takes a readonly list", async () => {
        const ids = [A, B, A] as const;
        const fake = fakeChain({
            scores: [0, 4, 0],
            counts: [
                { up: 1, down: 0 },
                { up: 6, down: 1 },
                { up: 1, down: 0 },
            ],
        });
        const read = unwrapOk(await readHonour(fake.chain, ids));
        expect(read.tallies.map((t) => t.subjectId)).toEqual(ids);
        expect(read.counts?.map((c) => [c.subjectId, c.up])).toEqual([
            [A, 1],
            [B, 6],
            [A, 1],
        ]);
    });

    // A runtime from before the upgrade is an answer, not a failure.
    it("answers counts null and sends no counts query when the runtime has none", async () => {
        const fake = fakeChain({
            scores: [3],
            entries: ["Honour.Tally", "MultiBlockMigrations.Cursor"],
        });
        const read = unwrapOk(await readHonour(fake.chain, [A]));
        expect(read.counts).toBeNull();
        expect(read.tallies).toEqual([{ subjectId: A, score: 3, hasStoredTally: true }]);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.getCursor).not.toHaveBeenCalled();
    });

    it("answers counts null when the runtime has no Honour pallet at all", async () => {
        const fake = fakeChain({ scores: [undefined], entries: [] });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toBeNull();
        expect(fake.getCounts).not.toHaveBeenCalled();
    });

    // The new runtime lists Counts from its first block, while the backfill
    // still runs.
    it("answers counts null while a runtime migration runs", async () => {
        const fake = fakeChain({ scores: [0], counts: [undefined], cursor: { type: "Active" } });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toBeNull();
    });

    // The block that sets new code has its metadata, Counts included, but its
    // migrations start in the next block, which also records the upgrade.
    it("answers counts null at the block that sets new code", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [undefined],
            lastUpgrade: { spec_name: "next-people-paseo", spec_version: 3006000 },
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toBeNull();
    });

    it("answers counts null when the runtime has not recorded any upgrade yet", async () => {
        const fake = fakeChain({ scores: [0], counts: [undefined], lastUpgrade: ABSENT });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toBeNull();
    });

    it("answers counts null when the last upgrade names another runtime", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [undefined],
            lastUpgrade: { spec_name: "other", spec_version: 3006900 },
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toBeNull();
    });

    it("reads counts on a runtime that does not record upgrades", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [{ up: 1, down: 0 }],
            entries: ["Honour.Tally", "Honour.Counts", "MultiBlockMigrations.Cursor"],
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toHaveLength(1);
        expect(fake.getLastUpgrade).not.toHaveBeenCalled();
    });

    it("reads counts on a runtime without multi-block migrations", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [{ up: 1, down: 0 }],
            entries: ["Honour.Tally", "Honour.Counts"],
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toHaveLength(1);
        expect(fake.getCursor).not.toHaveBeenCalled();
    });

    it("reads a null entry as no votes", async () => {
        const fake = fakeChain({ scores: [undefined], counts: [null] });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toEqual([
            { subjectId: A, up: 0, down: 0, hasStoredCounts: false },
        ]);
    });

    // Metadata only proves Counts exists; untyped, any layout looks identical.
    it.each([
        ["a bigint", { up: 1n, down: 0 }],
        ["a string", { up: "1", down: 0 }],
        ["a negative count", { up: -1, down: 0 }],
        ["a count above u32", { up: 4_294_967_296, down: 0 }],
        ["a fraction", { up: 1.5, down: 0 }],
        ["a missing field", { up: 1 }],
        ["a plain number", 7],
    ])("rejects %s as undecodable", async (_name, value) => {
        const fake = fakeChain({ scores: [0], counts: [value] });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
    });

    it("rejects answers that do not cover every subject", async () => {
        expect(
            unwrapErr(await readHonour(fakeChain({ scores: [0], counts: [] }).chain, [A])),
        ).toBeInstanceOf(ReputationDecodeError);
        expect(
            unwrapErr(await readHonour(fakeChain({ scores: [], counts: [undefined] }).chain, [A])),
        ).toBeInstanceOf(ReputationDecodeError);
    });

    it("rejects an invalid subject id before any read", async () => {
        const fake = fakeChain();
        expect(unwrapErr(await readHonour(fake.chain, [A, "0x12" as SubjectId]))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });

    // The same limit as readHonourTallies, so both read paths take the same pages.
    it("reads at most as many subjects as readHonourTallies, before any read", async () => {
        const fake = fakeChain();
        const tooMany = Array<SubjectId>(MAX_HONOUR_TALLY_READ_IDS + 1).fill(A);
        expect(unwrapErr(await readHonour(fake.chain, tooMany))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(unwrapErr(await readHonourCounts(fake.chain, tooMany))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        const most = Array<SubjectId>(MAX_HONOUR_TALLY_READ_IDS).fill(A);
        const full = fakeChain({
            scores: Array(MAX_HONOUR_TALLY_READ_IDS).fill(0),
            counts: Array(MAX_HONOUR_TALLY_READ_IDS).fill({ up: 1, down: 0 }),
        });
        expect(unwrapOk(await readHonour(full.chain, most)).counts).toHaveLength(
            MAX_HONOUR_TALLY_READ_IDS,
        );
    });

    it("stops before any read when the signal is already aborted", async () => {
        const fake = fakeChain();
        const controller = new AbortController();
        controller.abort(new Error("stop"));
        const error = unwrapErr(await readHonour(fake.chain, [A], { signal: controller.signal }));
        expect(error.message).toBe("stop");
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("stops waiting when the signal aborts during the reads", async () => {
        const fake = fakeChain();
        fake.getCounts.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const read = readHonour(fake.chain, [A], { signal: controller.signal });
        await vi.waitFor(() => expect(fake.getCounts).toHaveBeenCalled());
        controller.abort(new Error("stop"));
        expect(unwrapErr(await read).message).toBe("stop");
    });
});

describe("readHonourCounts", () => {
    it("reads counts at one block and reports it once", async () => {
        const fake = fakeChain({ counts: [{ up: 2, down: 1 }] });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A]))).toEqual({
            at: AT,
            counts: [{ subjectId: A, up: 2, down: 1, hasStoredCounts: true }],
        });
    });

    it("answers counts null on a runtime without them", async () => {
        const fake = fakeChain({ entries: ["Honour.Tally"] });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A], { at: GIVEN }))).toEqual({
            at: GIVEN,
            counts: null,
        });
    });
});

describe("honourCountsMatchScore", () => {
    it("holds when the score is up minus down minus one", () => {
        expect(honourCountsMatchScore(-1, { up: 0, down: 0 })).toBe(true);
        expect(honourCountsMatchScore(0, { up: 1, down: 0 })).toBe(true);
        expect(honourCountsMatchScore(-2, { up: 0, down: 1 })).toBe(true);
    });

    // A backfill that has not reached a subject yet leaves its score alone.
    it("fails for counts that miss votes the score holds", () => {
        expect(honourCountsMatchScore(0, { up: 0, down: 0 })).toBe(false);
    });
});
