// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { unwrapErr, unwrapOk } from "@parity/result";
import { asProductId } from "@parity/truapi";
import { describe, expect, it, vi } from "vitest";
import {
    ReputationDecodeError,
    ReputationError,
    ReputationInputError,
    ReputationUnavailableError,
} from "./errors.js";
import { AT, BLOCK, COUNTING_VOTES, TALLYING, fakeChain, typedOnlyChain } from "./honour-fake.js";
import { HONOUR_STORAGE_VERSION_KEY } from "./honour-storage.js";
import {
    MAX_HONOUR_TALLY_READ_IDS,
    honourSubjectId,
    readHonourTallies,
    readHonourTally,
    type HonourSnapshot,
    type HonourSubject,
    type SubjectId,
} from "./honour.js";

const SUBJECT: SubjectId = `0x${"ab".repeat(32)}`;
const OTHER: SubjectId = `0x${"cd".repeat(32)}`;
const SNAPSHOT: HonourSnapshot = { blockHash: `0x${"34".repeat(32)}`, blockNumber: 17 };
const READ_AT = { at: BLOCK.hash, signal: undefined };

/** A runtime that keeps `Honour.Tally`, as every network does before individuality-community#299. */
function tallying(tallies: unknown[] = [undefined]) {
    return fakeChain({ tallies, entries: TALLYING });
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

// The 0.3.0 reads, deprecated for readHonour. They read both runtimes.
describe("readHonourTallies", () => {
    // A page of subjects costs one storage request, not one per subject.
    it("reads every subject at one block in one request, in order", async () => {
        const fake = tallying([3, undefined]);
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT, OTHER]))).toEqual([
            { subjectId: SUBJECT, score: 3, hasStoredTally: true, at: AT },
            { subjectId: OTHER, score: -1, hasStoredTally: false, at: AT },
        ]);
        expect(fake.getFinalizedBlock).toHaveBeenCalledOnce();
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[SUBJECT], [OTHER]], READ_AT);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    // individuality-community#299 drops Tally and derives the score from Counts.
    it("derives the scores from Counts on a runtime without Tally", async () => {
        const fake = fakeChain({ counts: [{ up: 3, down: 1 }, undefined] });
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT, OTHER]))).toEqual([
            { subjectId: SUBJECT, score: 1, hasStoredTally: true, at: AT },
            { subjectId: OTHER, score: -1, hasStoredTally: false, at: AT },
        ]);
        expect(fake.getCounts).toHaveBeenCalledExactlyOnceWith([[SUBJECT], [OTHER]], READ_AT);
        expect(fake.rawQuery).toHaveBeenCalledExactlyOnceWith(HONOUR_STORAGE_VERSION_KEY, READ_AT);
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    // The new pallet keeps counts at -1 when up equals down; the old one never stored -1.
    it("reports a counted subject whose votes cancel out as stored", async () => {
        const fake = fakeChain({ counts: [{ up: 2, down: 2 }] });
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT]))).toEqual([
            { subjectId: SUBJECT, score: -1, hasStoredTally: true, at: AT },
        ]);
    });

    // Local copies ran an earlier version of #299 that kept both maps.
    it("reads Tally, not the counts, on a runtime that keeps both maps", async () => {
        const fake = fakeChain({
            tallies: [5],
            counts: [{ up: 1, down: 0 }],
            entries: ["Honour.Tally", "Honour.Counts"],
        });
        expect(unwrapOk(await readHonourTallies(fake.chain, [SUBJECT]))[0].score).toBe(5);
        expect(fake.getCounts).not.toHaveBeenCalled();
        expect(fake.rawQuery).not.toHaveBeenCalled();
    });

    it.each([[COUNTING_VOTES], [null], ["0x0000"]])(
        "fails as unavailable while pallet-honour counts the votes (storage version %j)",
        async (version) => {
            const fake = fakeChain({ counts: [{ up: 1, down: 0 }], version });
            expect(unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]))).toBeInstanceOf(
                ReputationUnavailableError,
            );
            expect(unwrapErr(await readHonourTally(fake.chain, SUBJECT))).toBeInstanceOf(
                ReputationUnavailableError,
            );
        },
    );

    it("fails on a runtime without Honour scores", async () => {
        const fake = fakeChain({ entries: [] });
        const error = unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error).not.toBeInstanceOf(ReputationUnavailableError);
    });

    // As in 0.3.0, also for a client this release no longer reads.
    it("answers no subjects without reading the chain", async () => {
        const fake = tallying();
        expect(unwrapOk(await readHonourTallies(fake.chain, []))).toEqual([]);
        expect(unwrapOk(await readHonourTallies(typedOnlyChain().chain, []))).toEqual([]);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getStaticApis).not.toHaveBeenCalled();
    });

    it("rejects an answer that does not cover every subject", async () => {
        const fake = tallying([3]);
        expect(unwrapErr(await readHonourTallies(fake.chain, [SUBJECT, OTHER]))).toBeInstanceOf(
            ReputationDecodeError,
        );
    });

    it.each([
        [[SUBJECT, "0x12" as SubjectId]],
        [Array(MAX_HONOUR_TALLY_READ_IDS + 1).fill(SUBJECT)],
        [SUBJECT as unknown as SubjectId[]],
    ])("rejects invalid subject IDs before any read: %#", async (subjectIds) => {
        const fake = tallying();
        expect(unwrapErr(await readHonourTallies(fake.chain, subjectIds))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("reads the most subject IDs one call takes", async () => {
        const subjectIds = Array<SubjectId>(MAX_HONOUR_TALLY_READ_IDS).fill(SUBJECT);
        const fake = tallying(Array(MAX_HONOUR_TALLY_READ_IDS).fill(1));
        expect(unwrapOk(await readHonourTallies(fake.chain, subjectIds))).toHaveLength(
            MAX_HONOUR_TALLY_READ_IDS,
        );
    });

    // The 0.3.0 chain shape: a typed Tally read cannot follow a runtime upgrade.
    it("rejects a client that offers only the typed Tally, before any read", async () => {
        const fake = typedOnlyChain();
        expect(unwrapErr(await readHonourTallies(fake.chain, [SUBJECT]))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(unwrapErr(await readHonourTally(fake.chain, SUBJECT))).toBeInstanceOf(
            ReputationInputError,
        );
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getValues).not.toHaveBeenCalled();
    });
});

describe("readHonourTally", () => {
    it("reports the pallet default without inventing a storage entry", async () => {
        const fake = tallying();
        expect(unwrapOk(await readHonourTally(fake.chain, SUBJECT))).toEqual({
            subjectId: SUBJECT,
            score: -1,
            hasStoredTally: false,
            at: AT,
        });
        expect(fake.getFinalizedBlock).toHaveBeenCalledOnce();
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[SUBJECT]], READ_AT);
    });

    it.each([0, -1, -2, 3, -2_147_483_648, 2_147_483_647])(
        "preserves a stored signed 32-bit tally: %s",
        async (score) => {
            const result = unwrapOk(await readHonourTally(tallying([score]).chain, SUBJECT));
            expect(result.score).toBe(score);
            expect(result.hasStoredTally).toBe(true);
        },
    );

    it("reads one subject's derived score", async () => {
        const fake = fakeChain({ counts: [{ up: 0, down: 2 }] });
        expect(unwrapOk(await readHonourTally(fake.chain, SUBJECT))).toEqual({
            subjectId: SUBJECT,
            score: -3,
            hasStoredTally: true,
            at: AT,
        });
    });

    it("uses a supplied snapshot without fetching another block", async () => {
        const fake = tallying([2]);
        const signal = new AbortController().signal;
        const result = unwrapOk(
            await readHonourTally(fake.chain, SUBJECT, { at: SNAPSHOT, signal }),
        );
        expect(result.at).toEqual(SNAPSHOT);
        expect(result.at).not.toBe(SNAPSHOT);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        const at = { at: SNAPSHOT.blockHash, signal };
        expect(fake.getStaticApis).toHaveBeenCalledExactlyOnceWith(at);
        expect(fake.getTallies).toHaveBeenCalledExactlyOnceWith([[SUBJECT]], at);
    });

    it.each(["0x12", `0x${"ab".repeat(33)}`, `0x${"zz".repeat(32)}`, "", null, 3])(
        "rejects an invalid Subject ID before any read: %s",
        async (subjectId) => {
            const fake = tallying();
            expect(
                unwrapErr(await readHonourTally(fake.chain, subjectId as SubjectId)),
            ).toBeInstanceOf(ReputationInputError);
            expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
            expect(fake.getTallies).not.toHaveBeenCalled();
        },
    );

    it.each([null, "best", {}, { ...SNAPSHOT, blockNumber: -1 }, { ...SNAPSHOT, blockHash: "0x" }])(
        "rejects an invalid explicit snapshot: %s",
        async (snapshot) => {
            const fake = tallying();
            expect(
                unwrapErr(
                    await readHonourTally(fake.chain, SUBJECT, { at: snapshot as HonourSnapshot }),
                ),
            ).toBeInstanceOf(ReputationInputError);
            expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
            expect(fake.getTallies).not.toHaveBeenCalled();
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
        expect(unwrapErr(await readHonourTally(tallying([score]).chain, SUBJECT))).toBeInstanceOf(
            ReputationDecodeError,
        );
    });

    it("rejects invalid finalized block data before reading storage", async () => {
        const fake = tallying();
        fake.getFinalizedBlock.mockResolvedValue({ ...BLOCK, number: Number.NaN });
        expect(unwrapErr(await readHonourTally(fake.chain, SUBJECT))).toBeInstanceOf(
            ReputationDecodeError,
        );
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("returns a block lookup failure with its original cause", async () => {
        const fake = tallying();
        const cause = new Error("Node unavailable");
        fake.getFinalizedBlock.mockRejectedValue(cause);
        const error = unwrapErr(await readHonourTally(fake.chain, SUBJECT));
        expect(error).toBeInstanceOf(ReputationError);
        expect(error.cause).toBe(cause);
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("returns a storage failure with its original cause", async () => {
        const fake = tallying();
        const cause = new Error("Block unavailable");
        fake.getTallies.mockRejectedValue(cause);
        expect(unwrapErr(await readHonourTally(fake.chain, SUBJECT)).cause).toBe(cause);
    });

    it("rejects an aborted call before any read", async () => {
        const fake = tallying();
        const controller = new AbortController();
        controller.abort(new Error("Cancelled"));
        expect(
            unwrapErr(await readHonourTally(fake.chain, SUBJECT, { signal: controller.signal }))
                .cause,
        ).toBe(controller.signal.reason);
        expect(fake.getFinalizedBlock).not.toHaveBeenCalled();
        expect(fake.getTallies).not.toHaveBeenCalled();
    });

    it("stops waiting for a block when the caller aborts", async () => {
        const fake = tallying();
        fake.getFinalizedBlock.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        const pending = readHonourTally(fake.chain, SUBJECT, { signal: controller.signal });
        await vi.waitFor(() => expect(fake.getFinalizedBlock).toHaveBeenCalled());
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
        expect(fake.getTallies).not.toHaveBeenCalled();
        expect(removed).toHaveBeenCalledOnce();
    });

    it("removes the listener when the source aborts before the listener is added", async () => {
        const fake = tallying();
        const controller = new AbortController();
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        fake.getFinalizedBlock.mockImplementation(() => {
            controller.abort(new Error("Cancelled"));
            return new Promise(() => {});
        });
        expect(
            unwrapErr(await readHonourTally(fake.chain, SUBJECT, { signal: controller.signal }))
                .cause,
        ).toBe(controller.signal.reason);
        expect(fake.getTallies).not.toHaveBeenCalled();
        expect(removed).toHaveBeenCalledOnce();
    });

    it("stops waiting for storage when the caller aborts", async () => {
        const fake = tallying();
        fake.getTallies.mockImplementation(() => new Promise(() => {}));
        const controller = new AbortController();
        const pending = readHonourTally(fake.chain, SUBJECT, {
            at: SNAPSHOT,
            signal: controller.signal,
        });
        await vi.waitFor(() => expect(fake.getTallies).toHaveBeenCalledOnce());
        controller.abort(new Error("Cancelled"));
        expect(unwrapErr(await pending).cause).toBe(controller.signal.reason);
    });

    it("removes abort listeners after successful reads", async () => {
        const signal = new AbortController().signal;
        const added = vi.spyOn(signal, "addEventListener");
        const removed = vi.spyOn(signal, "removeEventListener");
        unwrapOk(await readHonourTally(tallying([2]).chain, SUBJECT, { signal }));
        // The finalized block, the metadata and the tally.
        expect(added).toHaveBeenCalledTimes(3);
        expect(removed).toHaveBeenCalledTimes(3);
    });
});
