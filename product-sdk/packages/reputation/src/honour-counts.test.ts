// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { CompatibilityLevel } from "polkadot-api";
import { describe, expect, it, vi } from "vitest";
import {
    ReputationDecodeError,
    ReputationError,
    ReputationInputError,
    ReputationUnavailableError,
} from "./errors.js";
import { readHonour, readHonourCounts, type HonourReadsChain } from "./honour-counts.js";
import { HONOUR_STORAGE_VERSION_KEY } from "./honour-storage.js";
import { type HonourSnapshot, MAX_HONOUR_TALLY_READ_IDS, type SubjectId } from "./honour.js";

const A: SubjectId = `0x${"ab".repeat(32)}`;
const B: SubjectId = `0x${"cd".repeat(32)}`;
const BLOCK = { hash: `0x${"12".repeat(32)}`, number: 42 };
const AT: HonourSnapshot = { blockHash: BLOCK.hash, blockNumber: BLOCK.number };
const GIVEN: HonourSnapshot = { blockHash: `0x${"34".repeat(32)}`, blockNumber: 17 };
const U32_MAX = 4_294_967_295;

/** The runtime of individuality-community#299: votes counted, no `Tally`. */
const COUNTING = ["Honour.Counts"];
/** A runtime from before it: scores in `Tally`, no counts. */
const TALLYING = ["Honour.Tally"];
/** pallet-honour's storage version once every vote is counted, little-endian. */
const COUNTED = "0x0200";
/** The storage version before the counting migration completes. */
const COUNTING_VOTES = "0x0100";

interface FakeOptions {
    scores?: unknown[];
    counts?: unknown[];
    /** Entries the runtime's metadata lists, as `Pallet.Entry`. */
    entries?: string[];
    /** pallet-honour's raw storage version; `null` when the chain holds none. */
    version?: unknown;
}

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
    entries = COUNTING,
    version = COUNTED,
}: FakeOptions = {}) {
    const getFinalizedBlock = vi.fn(async () => BLOCK);
    const getTallies = vi.fn(async () => scores);
    const getCounts = vi.fn(async () => counts);
    const rawQuery = vi.fn(async () => version as string | null);
    const getStaticApis = vi.fn(async () => ({ compat: compatOf(entries) }));
    const chain: HonourReadsChain = {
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
    return { chain, getFinalizedBlock, getTallies, getCounts, rawQuery, getStaticApis };
}

describe("readHonour on a runtime that counts votes", () => {
    // Browse shows a score with its counts; here both come from one read.
    it("derives the scores from the counts it reads, at one block", async () => {
        const fake = fakeChain({ counts: [{ up: 3, down: 1 }, undefined] });
        expect(unwrapOk(await readHonour(fake.chain, [A, B]))).toEqual({
            at: AT,
            tallies: [
                { subjectId: A, score: 1, hasStoredTally: true },
                { subjectId: B, score: -1, hasStoredTally: false },
            ],
            counts: [
                { subjectId: A, up: 3, down: 1, hasStoredCounts: true },
                { subjectId: B, up: 0, down: 0, hasStoredCounts: false },
            ],
        });
        const at = { at: BLOCK.hash, signal: undefined };
        expect(fake.getFinalizedBlock).toHaveBeenCalledOnce();
        expect(fake.getStaticApis).toHaveBeenCalledExactlyOnceWith(at);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[A], [B]], at);
        expect(fake.rawQuery).toHaveBeenCalledExactlyOnceWith(HONOUR_STORAGE_VERSION_KEY, at);
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    // The pallet keeps an entry until both counts return to 0.
    it("reports a stored entry at the default score when the votes cancel out", async () => {
        const fake = fakeChain({ counts: [{ up: 2, down: 2 }] });
        expect(unwrapOk(await readHonour(fake.chain, [A])).tallies).toEqual([
            { subjectId: A, score: -1, hasStoredTally: true },
        ]);
    });

    // VoteCounts::score saturates at the bounds of the pallet's i32 score.
    it.each([
        [{ up: 0, down: U32_MAX }, -2_147_483_648],
        [{ up: U32_MAX, down: 0 }, 2_147_483_647],
        [{ up: 2_147_483_648, down: 0 }, 2_147_483_647],
        [{ up: 2_147_483_647, down: 0 }, 2_147_483_646],
        [{ up: 0, down: 2_147_483_647 }, -2_147_483_648],
        [{ up: 0, down: 2_147_483_646 }, -2_147_483_647],
    ])("saturates the score of %o at %s", async (counts, score) => {
        const fake = fakeChain({ counts: [counts] });
        expect(unwrapOk(await readHonour(fake.chain, [A])).tallies[0].score).toBe(score);
    });

    it("reads at a given snapshot without asking for the finalized block", async () => {
        const fake = fakeChain({ counts: [{ up: 3, down: 0 }] });
        const read = unwrapOk(await readHonour(fake.chain, [A], { at: GIVEN }));
        expect(read.at).toEqual(GIVEN);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        const at = { at: GIVEN.blockHash, signal: undefined };
        expect(fake.getStaticApis).toHaveBeenCalledWith(at);
        expect(fake.getCounts).toHaveBeenCalledWith([[A]], at);
        expect(fake.rawQuery).toHaveBeenCalledWith(HONOUR_STORAGE_VERSION_KEY, at);
    });

    it("keeps order and duplicates, and takes a readonly list", async () => {
        const ids = [A, B, A] as const;
        const fake = fakeChain({
            counts: [
                { up: 1, down: 0 },
                { up: 6, down: 1 },
                { up: 1, down: 0 },
            ],
        });
        const read = unwrapOk(await readHonour(fake.chain, ids));
        expect(read.tallies.map((t) => [t.subjectId, t.score])).toEqual([
            [A, 0],
            [B, 4],
            [A, 0],
        ]);
        expect(read.counts?.map((c) => c.subjectId)).toEqual(ids);
    });

    it("reads counts at a later storage version too", async () => {
        const fake = fakeChain({ counts: [{ up: 1, down: 0 }], version: "0x0300" });
        expect(unwrapOk(await readHonour(fake.chain, [A])).counts).toHaveLength(1);
    });

    // At the block that sets the new code its migrations have not run, and
    // while they run, Counts misses votes and the subjects it reached have
    // lost their Tally: no score at that block is right.
    it.each([
        ["the counting migration runs", COUNTING_VOTES],
        ["the chain holds no storage version", null],
        ["the migration from version 0 runs first", "0x0000"],
    ])("fails as unavailable while %s", async (_name, version) => {
        const fake = fakeChain({ counts: [{ up: 1, down: 0 }], version });
        const error = unwrapErr(await readHonour(fake.chain, [A]));
        expect(error).toBeInstanceOf(ReputationUnavailableError);
        expect(error.message).toContain("#42");
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it.each([["0x02"], ["0x020000"], ["0xzz00"], [2]])(
        "rejects the storage version %j as undecodable",
        async (version) => {
            const fake = fakeChain({ counts: [undefined], version });
            expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(
                ReputationDecodeError,
            );
        },
    );

    it("reads a null entry as no votes", async () => {
        const fake = fakeChain({ counts: [null] });
        expect(unwrapOk(await readHonour(fake.chain, [A]))).toMatchObject({
            tallies: [{ subjectId: A, score: -1, hasStoredTally: false }],
            counts: [{ subjectId: A, up: 0, down: 0, hasStoredCounts: false }],
        });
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
    ])("fails the whole read on %s", async (_name, value) => {
        const fake = fakeChain({ counts: [value] });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
    });

    it("rejects counts that do not cover every subject", async () => {
        const fake = fakeChain({ counts: [undefined] });
        expect(unwrapErr(await readHonour(fake.chain, [A, B]))).toBeInstanceOf(
            ReputationDecodeError,
        );
    });
});

describe("readHonour on a runtime that keeps Tally", () => {
    // A runtime from before the upgrade is an answer, not a failure.
    it("reads the scores from Tally and answers counts null", async () => {
        const fake = fakeChain({ scores: [3, undefined], entries: TALLYING });
        expect(unwrapOk(await readHonour(fake.chain, [A, B]))).toEqual({
            at: AT,
            tallies: [
                { subjectId: A, score: 3, hasStoredTally: true },
                { subjectId: B, score: -1, hasStoredTally: false },
            ],
            counts: null,
        });
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[A], [B]], {
            at: BLOCK.hash,
            signal: undefined,
        });
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    // Local copies ran an earlier version of #299 that kept both maps.
    it("reads both maps from a runtime that keeps both", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [{ up: 1, down: 0 }],
            entries: ["Honour.Tally", "Honour.Counts"],
        });
        expect(unwrapOk(await readHonour(fake.chain, [A]))).toEqual({
            at: AT,
            tallies: [{ subjectId: A, score: 0, hasStoredTally: true }],
            counts: [{ subjectId: A, up: 1, down: 0, hasStoredCounts: true }],
        });
    });

    it("keeps the scores from Tally and answers counts null while they are counted", async () => {
        const fake = fakeChain({
            scores: [0],
            counts: [undefined],
            entries: ["Honour.Tally", "Honour.Counts"],
            version: COUNTING_VOTES,
        });
        expect(unwrapOk(await readHonour(fake.chain, [A]))).toEqual({
            at: AT,
            tallies: [{ subjectId: A, score: 0, hasStoredTally: true }],
            counts: null,
        });
    });

    it("rejects tallies that do not cover every subject", async () => {
        const fake = fakeChain({ scores: [], entries: TALLYING });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
    });

    it("rejects a tally outside the i32 range", async () => {
        const fake = fakeChain({ scores: [2_147_483_648], entries: TALLYING });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
    });
});

describe("readHonour", () => {
    it("fails on a runtime that keeps no Honour scores, not as unavailable", async () => {
        const fake = fakeChain({ entries: [] });
        const error = unwrapErr(await readHonour(fake.chain, [A]));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error).not.toBeInstanceOf(ReputationUnavailableError);
        expect(fake.getTallies).not.toHaveBeenCalled();
        expect(fake.getCounts).not.toHaveBeenCalled();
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
            counts: Array(MAX_HONOUR_TALLY_READ_IDS).fill({ up: 1, down: 0 }),
        });
        expect(unwrapOk(await readHonour(full.chain, most)).tallies).toHaveLength(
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
        expect(fake.getStaticApis).not.toHaveBeenCalled();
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
    it("reads counts at one block and reports it once, without the scores", async () => {
        const fake = fakeChain({ counts: [{ up: 2, down: 1 }] });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A]))).toEqual({
            at: AT,
            counts: [{ subjectId: A, up: 2, down: 1, hasStoredCounts: true }],
        });
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("answers counts null on a runtime without them, without reading the version", async () => {
        const fake = fakeChain({ entries: TALLYING });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A], { at: GIVEN }))).toEqual({
            at: GIVEN,
            counts: null,
        });
        expect(fake.getTallies).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    it("answers counts null while they are counted, not an error", async () => {
        const fake = fakeChain({ counts: [{ up: 1, down: 0 }], version: COUNTING_VOTES });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A])).counts).toBeNull();
    });

    it("answers counts null on a runtime without Honour", async () => {
        const fake = fakeChain({ entries: [] });
        expect(unwrapOk(await readHonourCounts(fake.chain, [A])).counts).toBeNull();
    });
});

describe("readHonour edge cases", () => {
    it("stops waiting when the signal aborts during the storage version read", async () => {
        const fake = fakeChain({ counts: [undefined] });
        fake.rawQuery.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const read = readHonour(fake.chain, [A], { signal: controller.signal });
        await vi.waitFor(() => expect(fake.rawQuery).toHaveBeenCalled());
        controller.abort(new Error("stop"));
        expect(unwrapErr(await read).message).toBe("stop");
    });

    // As readHonourTallies([]) answers without reading storage.
    it("answers no subjects without reading storage, also while votes are counted", async () => {
        const fake = fakeChain({ version: COUNTING_VOTES });
        expect(unwrapOk(await readHonour(fake.chain, []))).toEqual({
            at: AT,
            tallies: [],
            counts: [],
        });
        expect(unwrapOk(await readHonourCounts(fake.chain, []))).toEqual({ at: AT, counts: [] });
        const tallying = fakeChain({ entries: TALLYING });
        expect(unwrapOk(await readHonour(tallying.chain, []))).toEqual({
            at: AT,
            tallies: [],
            counts: null,
        });
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
        expect(tallying.getTallies).not.toHaveBeenCalled();
    });

    // A client from another polkadot-api major may not report compatibility.
    it("fails as an input error when the client reports no metadata compatibility", async () => {
        const fake = fakeChain({ counts: [undefined] });
        fake.getStaticApis.mockResolvedValue({} as Awaited<ReturnType<typeof fake.getStaticApis>>);
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationInputError);
        expect(unwrapErr(await readHonourCounts(fake.chain, [A]))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getCounts).not.toHaveBeenCalled();
    });
});
