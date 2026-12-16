// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { type Mock, describe, expect, it, vi } from "vitest";
import {
    ReputationDecodeError,
    ReputationError,
    ReputationInputError,
    ReputationUnavailableError,
} from "./errors.js";
import { AT, BLOCK, COUNTING_VOTES, TALLYING, fakeChain, typedOnlyChain } from "./honour-fake.js";
import { HONOUR_STORAGE_VERSION_KEY } from "./honour-storage.js";
import {
    type HonourChain,
    type HonourSnapshot,
    MAX_HONOUR_TALLY_READ_IDS,
    readHonour,
    type SubjectId,
} from "./honour.js";

const A: SubjectId = `0x${"ab".repeat(32)}`;
const B: SubjectId = `0x${"cd".repeat(32)}`;
const GIVEN: HonourSnapshot = { blockHash: `0x${"34".repeat(32)}`, blockNumber: 17 };
const READ_AT = { at: BLOCK.hash, signal: undefined };
const U32_MAX = 4_294_967_295;

describe("readHonour on a runtime that counts votes", () => {
    // Browse shows a score with its votes; both come from one read.
    it("derives the scores from the counts it reads, at one block", async () => {
        const fake = fakeChain({ counts: [{ up: 3, down: 1 }, undefined] });
        expect(unwrapOk(await readHonour(fake.chain, [A, B]))).toEqual({
            at: AT,
            scores: [
                { subjectId: A, score: 1, votes: { up: 3, down: 1 } },
                { subjectId: B, score: -1, votes: { up: 0, down: 0 } },
            ],
        });
        expect(fake.getFinalizedBlock).toHaveBeenCalledOnce();
        expect(fake.getStaticApis).toHaveBeenCalledExactlyOnceWith(READ_AT);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[A], [B]], READ_AT);
        expect(fake.rawQuery).toHaveBeenCalledExactlyOnceWith(HONOUR_STORAGE_VERSION_KEY, READ_AT);
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    // The pallet keeps an entry until both counts return to 0.
    it("scores votes that cancel out at the default", async () => {
        const fake = fakeChain({ counts: [{ up: 2, down: 2 }] });
        expect(unwrapOk(await readHonour(fake.chain, [A])).scores).toEqual([
            { subjectId: A, score: -1, votes: { up: 2, down: 2 } },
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
        const [entry] = unwrapOk(await readHonour(fake.chain, [A])).scores;
        expect(entry).toEqual({ subjectId: A, score, votes: counts });
    });

    it("reads at a given snapshot without asking for the finalized block", async () => {
        const fake = fakeChain({ counts: [{ up: 3, down: 0 }] });
        const signal = new AbortController().signal;
        const read = unwrapOk(await readHonour(fake.chain, [A], { at: GIVEN, signal }));
        expect(read.at).toEqual(GIVEN);
        expect(read.at).not.toBe(GIVEN);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        const at = { at: GIVEN.blockHash, signal };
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
        expect(read.scores.map((s) => [s.subjectId, s.score])).toEqual([
            [A, 0],
            [B, 4],
            [A, 0],
        ]);
    });

    it("reads counts at a later storage version too", async () => {
        const fake = fakeChain({ counts: [{ up: 1, down: 0 }], version: "0x0300" });
        expect(unwrapOk(await readHonour(fake.chain, [A])).scores[0].votes).toEqual({
            up: 1,
            down: 0,
        });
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
        expect(error).toBeInstanceOf(ReputationError);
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
        expect(unwrapOk(await readHonour(fake.chain, [A])).scores).toEqual([
            { subjectId: A, score: -1, votes: { up: 0, down: 0 } },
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
    it("reads the scores from Tally with votes null, in one request", async () => {
        const fake = fakeChain({ tallies: [3, undefined], entries: TALLYING });
        expect(unwrapOk(await readHonour(fake.chain, [A, B]))).toEqual({
            at: AT,
            scores: [
                { subjectId: A, score: 3, votes: null },
                { subjectId: B, score: -1, votes: null },
            ],
        });
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[A], [B]], READ_AT);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    // Local copies ran an earlier version of #299 that kept both maps.
    it("reads the score from Tally and the votes from Counts on a runtime that keeps both", async () => {
        const fake = fakeChain({
            tallies: [0],
            counts: [{ up: 1, down: 0 }],
            entries: ["Honour.Tally", "Honour.Counts"],
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).scores).toEqual([
            { subjectId: A, score: 0, votes: { up: 1, down: 0 } },
        ]);
    });

    it("keeps the score from Tally with votes null while they are counted", async () => {
        const fake = fakeChain({
            tallies: [0],
            counts: [undefined],
            entries: ["Honour.Tally", "Honour.Counts"],
            version: COUNTING_VOTES,
        });
        expect(unwrapOk(await readHonour(fake.chain, [A])).scores).toEqual([
            { subjectId: A, score: 0, votes: null },
        ]);
    });

    it("rejects tallies that do not cover every subject", async () => {
        const fake = fakeChain({ tallies: [], entries: TALLYING });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
    });

    it.each([null, "1", 1n, Number.NaN, 1.5, -2_147_483_649, 2_147_483_648])(
        "rejects the tally %s",
        async (tally) => {
            const fake = fakeChain({ tallies: [tally], entries: TALLYING });
            expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(
                ReputationDecodeError,
            );
        },
    );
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

    it.each([
        [[A, "0x12" as SubjectId]],
        [Array(MAX_HONOUR_TALLY_READ_IDS + 1).fill(A)],
        [A as unknown as SubjectId[]],
    ])("rejects invalid subject ids before any read: %#", async (subjectIds) => {
        const fake = fakeChain();
        expect(unwrapErr(await readHonour(fake.chain, subjectIds))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });

    it("reads the most subject ids one call takes", async () => {
        const most = Array<SubjectId>(MAX_HONOUR_TALLY_READ_IDS).fill(A);
        const fake = fakeChain({
            counts: Array(MAX_HONOUR_TALLY_READ_IDS).fill({ up: 1, down: 0 }),
        });
        expect(unwrapOk(await readHonour(fake.chain, most)).scores).toHaveLength(
            MAX_HONOUR_TALLY_READ_IDS,
        );
    });

    // No subjects need no storage; the block still answers `at`.
    it("answers no subjects without reading storage, also while votes are counted", async () => {
        const fake = fakeChain({ version: COUNTING_VOTES });
        expect(unwrapOk(await readHonour(fake.chain, []))).toEqual({ at: AT, scores: [] });
        expect(unwrapOk(await readHonour(fake.chain, [], { at: GIVEN }))).toEqual({
            at: GIVEN,
            scores: [],
        });
        expect(fake.getStaticApis).not.toHaveBeenCalled();
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    // 0.3.0 took a typed Honour.Tally; that read cannot follow a runtime upgrade.
    it("rejects a client that offers only the typed Tally, before any read", async () => {
        const fake = typedOnlyChain();
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationInputError);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getValues).not.toHaveBeenCalled();
    });

    it("rejects a raw client without rawQuery", async () => {
        const fake = fakeChain();
        const { rawQuery: _, ...client } = fake.chain.raw.individuality;
        const chain = { raw: { individuality: client } } as unknown as HonourChain;
        expect(unwrapErr(await readHonour(chain, [A]))).toBeInstanceOf(ReputationInputError);
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });

    // A client from another polkadot-api major may not report compatibility.
    it("fails as an input error when the client reports no metadata compatibility", async () => {
        const fake = fakeChain({ counts: [undefined] });
        fake.getStaticApis.mockResolvedValue({} as Awaited<ReturnType<typeof fake.getStaticApis>>);
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationInputError);
        expect(fake.getCounts).not.toHaveBeenCalled();
    });

    it("rejects invalid finalized block data before reading storage", async () => {
        const fake = fakeChain();
        fake.getFinalizedBlock.mockResolvedValue({ ...BLOCK, number: Number.NaN });
        expect(unwrapErr(await readHonour(fake.chain, [A]))).toBeInstanceOf(ReputationDecodeError);
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });

    it("returns a storage failure with its original cause", async () => {
        const fake = fakeChain();
        const cause = new Error("Block unavailable");
        fake.getCounts.mockRejectedValue(cause);
        const error = unwrapErr(await readHonour(fake.chain, [A]));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error.cause).toBe(cause);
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

    it.each([
        ["the metadata", "getStaticApis"],
        ["the counts", "getCounts"],
        ["the storage version", "rawQuery"],
    ] as const)("stops waiting for %s when the signal aborts", async (_name, read) => {
        const fake = fakeChain({ counts: [undefined] });
        (fake[read] as Mock<() => Promise<unknown>>).mockImplementation(
            () => new Promise(() => {}),
        );
        const controller = new AbortController();
        const pending = readHonour(fake.chain, [A], { signal: controller.signal });
        await vi.waitFor(() => expect(fake[read]).toHaveBeenCalled());
        controller.abort(new Error("stop"));
        expect(unwrapErr(await pending).message).toBe("stop");
    });
});
