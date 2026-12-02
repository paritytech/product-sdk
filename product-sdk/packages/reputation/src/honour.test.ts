// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { describe, expect, it, vi } from "vitest";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";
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
    const product = (value: string): HonourSubject => ({ tag: "Product", value });

    // The host computes the same id before it votes, so a product reads the
    // score of the subject its users voted on.
    it("hashes the prefixed product name", () => {
        expect(unwrapOk(honourSubjectId(product("chess.dot")))).toBe(
            "0xf6c74224b43a0bd2953d3c5772fadf65608e46eb458c64be4cce6c0feba7b36e",
        );
    });

    it.each([" Chess.DOT ", "chess.dot\u0085", "\u3000chess.dot"])(
        "maps one product the way the host normalizes it: %j",
        (name) => {
            expect(unwrapOk(honourSubjectId(product(name)))).toBe(
                unwrapOk(honourSubjectId(product("chess.dot"))),
            );
        },
    );

    // An id the host never votes on would read the default score forever.
    it.each([
        "",
        " ",
        "chess",
        "localhost",
        "localhost:3000",
        "localhost.dot",
        "not a name.dot",
        "chess.dot.",
        "-chess.dot",
        "chess_board.dot",
        "\ufeffchess.dot",
        `${"a".repeat(64)}.dot`,
        `${"a.".repeat(127)}dot`,
    ])("rejects a name the host does not vote on: %j", (name) => {
        expect(unwrapErr(honourSubjectId(product(name)))).toBeInstanceOf(ReputationInputError);
    });

    it("accepts the longest name the host accepts", () => {
        const longest = `${`${"a".repeat(63)}.`.repeat(3)}${"a".repeat(60)}.dot`;
        expect(longest.length).toBe(256);
        expect(honourSubjectId(product(longest)).ok).toBe(true);
        expect(honourSubjectId(product(`${"a".repeat(63)}.dot`)).ok).toBe(true);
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
