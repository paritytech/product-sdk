// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-utils";
import { err, normalizeError, ok, type Result } from "@parity/result";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";

export type SubjectId = `0x${string}`;

/**
 * What an Honour vote is about, in the shape the host's `honour.vote` takes.
 * A product is identified by its full dotNS name, such as `chess.dot`.
 */
export type HonourSubject = { tag: "Product"; value: string };

const PRODUCT_PREFIX = "honour/subject/product:";
/** The longest product name the host accepts, in bytes. */
const PRODUCT_NAME_MAX_BYTES = 256;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// The set Rust's `str::trim` strips, which differs from `String.prototype.trim`.
const EDGE_WHITE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

/** The most subject ids {@link readHonourTallies} reads in one call. */
export const MAX_HONOUR_TALLY_READ_IDS = 1000;

/**
 * The subject id the People chain keys scores by:
 * `blake2b-256("honour/subject/product:" ++ name)`, with the name trimmed and
 * in ASCII lower case, as the host normalizes it before a vote. Fails with
 * {@link ReputationInputError} for a name the host does not vote on.
 */
export function honourSubjectId(subject: HonourSubject): Result<SubjectId, ReputationError> {
    try {
        const { tag } = subject;
        if (tag !== "Product") {
            const unknown: never = tag;
            throw new ReputationInputError(`Unknown Honour subject kind: ${String(unknown)}`);
        }
        const name = productName(subject.value);
        const id: SubjectId = `0x${bytesToHex(blake2b256(utf8ToBytes(PRODUCT_PREFIX + name)))}`;
        return ok(id);
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

/** `value` normalized the way the host parses a product id, which must name a published product. */
function productName(value: unknown): string {
    const name =
        typeof value === "string"
            ? value
                  .replace(EDGE_WHITE_SPACE, "")
                  .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
            : "";
    const labels = name.split(".");
    if (
        name.length > PRODUCT_NAME_MAX_BYTES ||
        labels.length < 2 ||
        !labels.every((label) => DNS_LABEL.test(label)) ||
        labels.slice(0, -1).join(".") === "localhost"
    ) {
        throw new ReputationInputError("A Honour subject must name a product by its dotNS name");
    }
    return name;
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
        // An explicit snapshot reads without waiting, so the read starts in this call.
        const snapshot =
            at === undefined || at === "finalized"
                ? await finalizedSnapshot(chain, signal)
                : checkedSnapshot(at);
        signal?.throwIfAborted();
        const rawScores = await abortable(query(snapshot.blockHash, signal), signal);
        signal?.throwIfAborted();
        if (!Array.isArray(rawScores) || rawScores.length !== subjectIds.length) {
            throw new ReputationDecodeError("Honour tallies must answer every subject in order");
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

/** The latest finalized block, the default snapshot. */
async function finalizedSnapshot(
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

/** A snapshot the caller passed, checked and copied. */
function checkedSnapshot(at: HonourSnapshot): HonourSnapshot {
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
