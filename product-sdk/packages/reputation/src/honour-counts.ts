// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { err, normalizeError, ok, type Result } from "@parity/result";
import { ReputationError, ReputationInputError } from "./errors.js";
import {
    checkSnapshot,
    checkSubjectId,
    type FinalizedBlocks,
    type HonourSnapshot,
    type HonourTally,
    MAX_HONOUR_TALLY_READ_IDS,
    type ReadHonourTallyOptions,
    readFinalizedSnapshot,
    type SubjectId,
} from "./honour.js";
import {
    type HonourStorageRead,
    type HonourUntypedChain,
    readHonourStorage,
} from "./honour-storage.js";

/**
 * Up and down votes on a subject, from `Honour.Counts`. A subject without an
 * entry has none: the runtime removes the entry when both return to 0.
 */
export interface HonourCounts {
    subjectId: SubjectId;
    up: number;
    down: number;
    /** Whether the chain holds an entry. A missing one reads as 0 and 0. */
    hasStoredCounts: boolean;
}

/** A subject's score, read with others at one block. */
export type HonourTallyEntry = Omit<HonourTally, "at">;

/** Counts of many subjects at one block, lined up with the subjects asked for. */
export interface HonourCountsPage {
    at: HonourSnapshot;
    /**
     * `null` when the runtime at `at` keeps no `Honour.Counts`, or has not
     * counted every vote into it yet: at the block that sets the code which
     * adds them, and while pallet-honour's counting migration runs.
     */
    counts: HonourCounts[] | null;
}

/** Scores and counts of many subjects at one block, lined up with the subjects asked for. */
export interface HonourReads extends HonourCountsPage {
    tallies: HonourTallyEntry[];
    /**
     * `null` when the runtime at `at` keeps no `Honour.Counts`, or keeps
     * `Honour.Tally` too and has not counted every vote into `Counts` yet. On a
     * runtime without `Tally`, {@link readHonour} fails with
     * {@link ReputationUnavailableError} until every vote is counted.
     */
    counts: HonourCounts[] | null;
}

/**
 * The part of a People chain client that {@link readHonourCounts} and
 * {@link readHonour} use: its raw client, read untyped. A chain client fits.
 */
export type HonourCountsChain = HonourUntypedChain;

/** The part of a People chain client that {@link readHonour} uses. */
export type HonourReadsChain = HonourUntypedChain;

/**
 * Read the up and down votes of `subjectIds` at one block, in their order.
 *
 * `counts` is `null`, an answer rather than an error, when the runtime at that
 * block keeps no `Honour.Counts`, and until pallet-honour has counted every
 * vote into it: at the block that sets the code which adds them, and while its
 * counting migration runs.
 */
export async function readHonourCounts(
    chain: HonourCountsChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourCountsPage, ReputationError>> {
    try {
        checkSubjectIds(subjectIds);
        const { signal } = options;
        const snapshot = await snapshotOf(chain, options);
        const { counts } = withMetadata(
            await readHonourStorage(chain.raw.individuality, subjectIds, snapshot, signal, {
                scores: false,
                counts: true,
            }),
        );
        return ok({ at: snapshot, counts });
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/**
 * Read the scores and the up and down votes of `subjectIds` at one block, in
 * their order, so a score and its counts come from the same state.
 *
 * A runtime that counts votes derives each score from the subject's counts,
 * `up - down - 1` saturating at the bounds of an i32, and this reads them once
 * for both. A runtime that keeps `Honour.Tally` stores the scores there, and
 * `counts` is `null` as for {@link readHonourCounts}. While pallet-honour
 * counts the votes of a runtime upgrade, the read fails with
 * {@link ReputationUnavailableError}, as {@link readHonourTallies} does.
 *
 * A `Counts` value that is not two u32s fails the whole read with
 * {@link ReputationDecodeError}.
 */
export async function readHonour(
    chain: HonourReadsChain,
    subjectIds: readonly SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourReads, ReputationError>> {
    try {
        checkSubjectIds(subjectIds);
        const { signal } = options;
        const snapshot = await snapshotOf(chain, options);
        const { scores, counts } = withMetadata(
            await readHonourStorage(chain.raw.individuality, subjectIds, snapshot, signal, {
                scores: true,
                counts: true,
            }),
        );
        return ok({ at: snapshot, tallies: scores ?? [], counts });
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

function withMetadata(read: HonourStorageRead | undefined): HonourStorageRead {
    if (!read) {
        throw new ReputationInputError(
            "The chain client's untyped api reports no runtime metadata compatibility: pass a polkadot-api 3 client",
        );
    }
    return read;
}

/** The same limits as {@link readHonourTallies}: an array of at most {@link MAX_HONOUR_TALLY_READ_IDS} valid ids. */
function checkSubjectIds(subjectIds: readonly SubjectId[]): void {
    if (!Array.isArray(subjectIds) || subjectIds.length > MAX_HONOUR_TALLY_READ_IDS) {
        throw new ReputationInputError(
            `Read at most ${MAX_HONOUR_TALLY_READ_IDS} Honour subject IDs per call`,
        );
    }
    subjectIds.forEach(checkSubjectId);
}

async function snapshotOf(
    chain: FinalizedBlocks,
    { at, signal }: ReadHonourTallyOptions,
): Promise<HonourSnapshot> {
    signal?.throwIfAborted();
    const snapshot =
        at === undefined || at === "finalized"
            ? await readFinalizedSnapshot(chain, signal)
            : checkSnapshot(at);
    signal?.throwIfAborted();
    return snapshot;
}
