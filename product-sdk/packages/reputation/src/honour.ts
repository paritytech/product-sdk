// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-utils";
import { err, normalizeError, ok, type Result } from "@parity/result";
import type { ProductId } from "@parity/truapi";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";

export type SubjectId = `0x${string}`;

/**
 * What an Honour vote is about, in the shape the host's `honour.vote` takes.
 * A product is identified by its normalized dotNS name, such as a product id
 * the host returned or `asProductId("chess.dot")`.
 */
export type HonourSubject = { tag: "Product"; value: ProductId };

const PRODUCT_PREFIX = "honour/subject/product:";
// What the host changes when it parses a product id: the edge characters
// Rust's `str::trim` strips, a set `String.prototype.trim` does not match, and
// ASCII capitals.
const NOT_NORMALIZED = /^\p{White_Space}|\p{White_Space}$|[A-Z]/u;

/** The most subject ids {@link readHonourTallies} reads in one call. */
export const MAX_HONOUR_TALLY_READ_IDS = 1000;

/**
 * The subject id the People chain keys scores by:
 * `blake2b-256("honour/subject/product:" ++ id)`. Fails with
 * {@link ReputationInputError} for an id that is not trimmed and in lower
 * case, since the host votes only on the normalized id.
 */
export function honourSubjectId(subject: HonourSubject): Result<SubjectId, ReputationError> {
    try {
        const { tag, value } = subject;
        if (tag !== "Product") {
            const unknown: never = tag;
            throw new ReputationInputError(`Unknown Honour subject kind: ${String(unknown)}`);
        }
        if (NOT_NORMALIZED.test(value)) {
            throw new ReputationInputError(
                `Honour subject ${JSON.stringify(value)} is not a normalized product id, such as chess.dot`,
            );
        }
        const id: SubjectId = `0x${bytesToHex(blake2b256(utf8ToBytes(PRODUCT_PREFIX + value)))}`;
        return ok(id);
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

export interface HonourSnapshot {
    blockHash: string;
    blockNumber: number;
}

interface FinalizedBlocks {
    raw: {
        individuality: {
            getFinalizedBlock(): Promise<{ hash: string; number: number }>;
        };
    };
}

export interface HonourChain extends FinalizedBlocks {
    individuality: {
        query: {
            Honour: {
                Tally: {
                    getValue(
                        subjectId: string,
                        options: { at: string; signal?: AbortSignal },
                    ): Promise<unknown>;
                };
            };
        };
    };
}

/** The part of a People chain client that {@link readHonourTallies} uses. */
export interface HonourTalliesChain extends FinalizedBlocks {
    individuality: {
        query: {
            Honour: {
                Tally: {
                    getValues(
                        keys: [string][],
                        options: { at: string; signal?: AbortSignal },
                    ): Promise<unknown[]>;
                };
            };
        };
    };
}

export interface ReadHonourTallyOptions {
    at?: "finalized" | HonourSnapshot;
    signal?: AbortSignal;
}

export interface HonourTally {
    subjectId: SubjectId;
    score: number;
    hasStoredTally: boolean;
    at: HonourSnapshot;
}

const HASH_32 = /^0x[0-9a-fA-F]{64}$/;
const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;

/** Read the tally at one block. A missing entry has the pallet's default score, -1. */
export async function readHonourTally(
    chain: HonourChain,
    subjectId: SubjectId,
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourTally, ReputationError>> {
    const read = await readTallies(chain, [subjectId], options, (at, signal) =>
        chain.individuality.query.Honour.Tally.getValue(subjectId, { at, signal }).then((score) => [
            score,
        ]),
    );
    return read.ok ? ok(read.value[0]) : read;
}

/**
 * Read the tallies of `subjectIds`, at most {@link MAX_HONOUR_TALLY_READ_IDS},
 * at one block in one storage request, in their order. A missing entry has the
 * pallet's default score, -1.
 */
export async function readHonourTallies(
    chain: HonourTalliesChain,
    subjectIds: SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourTally[], ReputationError>> {
    return readTallies(chain, subjectIds, options, (at, signal) =>
        chain.individuality.query.Honour.Tally.getValues(
            subjectIds.map((subjectId) => [subjectId]),
            { at, signal },
        ),
    );
}

/** The tallies `query` answers for `subjectIds` at the snapshot `options` picks. */
async function readTallies(
    chain: FinalizedBlocks,
    subjectIds: SubjectId[],
    options: ReadHonourTallyOptions,
    query: (at: string, signal?: AbortSignal) => Promise<unknown[]>,
): Promise<Result<HonourTally[], ReputationError>> {
    try {
        if (!Array.isArray(subjectIds) || subjectIds.length > MAX_HONOUR_TALLY_READ_IDS) {
            throw new ReputationInputError(
                `Read at most ${MAX_HONOUR_TALLY_READ_IDS} Honour subject IDs per call`,
            );
        }
        subjectIds.forEach(checkSubjectId);
        if (subjectIds.length === 0) return ok([]);
        const { signal, at } = options;
        signal?.throwIfAborted();
        // No await for an explicit snapshot, so the storage read starts in this call.
        const snapshot =
            at === undefined || at === "finalized"
                ? await readFinalizedSnapshot(chain, signal)
                : checkSnapshot(at);
        signal?.throwIfAborted();
        const rawScores = await abortable(query(snapshot.blockHash, signal), signal);
        signal?.throwIfAborted();
        if (!Array.isArray(rawScores) || rawScores.length !== subjectIds.length) {
            throw new ReputationDecodeError("Honour tally read must return one score per subject");
        }
        return ok(
            subjectIds.map((subjectId, index) => toTally(subjectId, rawScores[index], snapshot)),
        );
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

function checkSubjectId(subjectId: SubjectId): void {
    if (typeof subjectId !== "string" || !HASH_32.test(subjectId)) {
        throw new ReputationInputError("Subject ID must contain 32 bytes of hexadecimal data");
    }
}

async function readFinalizedSnapshot(
    chain: FinalizedBlocks,
    signal?: AbortSignal,
): Promise<HonourSnapshot> {
    const block = await abortable(chain.raw.individuality.getFinalizedBlock(), signal);
    const snapshot = { blockHash: block?.hash, blockNumber: block?.number };
    if (!validSnapshot(snapshot)) {
        throw new ReputationDecodeError("Finalized block has an invalid hash or number");
    }
    return snapshot;
}

function checkSnapshot(at: HonourSnapshot): HonourSnapshot {
    if (!validSnapshot(at)) {
        throw new ReputationInputError("Snapshot must contain a block hash and block number");
    }
    return { ...at };
}

function toTally(subjectId: SubjectId, rawScore: unknown, snapshot: HonourSnapshot): HonourTally {
    if (
        rawScore !== undefined &&
        (typeof rawScore !== "number" ||
            !Number.isInteger(rawScore) ||
            rawScore < I32_MIN ||
            rawScore > I32_MAX)
    ) {
        throw new ReputationDecodeError("Honour tally must be a signed 32-bit integer");
    }
    return {
        subjectId,
        score: rawScore === undefined ? -1 : rawScore,
        hasStoredTally: rawScore !== undefined,
        at: snapshot,
    };
}

function validSnapshot(value: unknown): value is HonourSnapshot {
    if (typeof value !== "object" || value === null) return false;
    const snapshot = value as HonourSnapshot;
    return (
        typeof snapshot.blockHash === "string" &&
        HASH_32.test(snapshot.blockHash) &&
        Number.isSafeInteger(snapshot.blockNumber) &&
        snapshot.blockNumber >= 0
    );
}

// The finalized-block API has no signal argument. Stop waiting when the caller aborts.
function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return operation;
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        operation.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (cause) => {
                signal.removeEventListener("abort", onAbort);
                reject(cause);
            },
        );
        if (signal.aborted) onAbort();
    });
}
