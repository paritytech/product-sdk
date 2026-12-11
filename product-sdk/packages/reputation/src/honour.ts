// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-utils";
import { err, normalizeError, ok, type Result } from "@parity/result";
import type { ProductId } from "@parity/truapi";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";

export type SubjectId = `0x${string}`;

/**
 * What an Honour vote is about, in the shape the host's `honour.vote` takes.
 * - `DotNs`: a product or a person, by their dotNS name, such as `chess.dot` or `alice.dot`.
 * - `Tag`: a word anyone can vote on, shared by every product, such as `rust`.
 * - `Item`: something that belongs to `scope`, by the scope's own `id`, such as
 *   item `item-8f3a` of `market.dot`.
 *
 * dotNS names are expected in the normalized form the host returns, such as
 * `asProductId("chess.dot")`. A name in another form hashes to a subject without votes.
 */
export type HonourSubject =
    | { tag: "DotNs"; value: ProductId }
    | { tag: "Tag"; value: string }
    | { tag: "Item"; value: { scope: ProductId; id: string } };

const DOTNS_PREFIX = "honour/subject/dotns:";
const TAG_PREFIX = "honour/subject/tag:";
const ITEM_PREFIX = "honour/subject/item:";
// ASCII only, so the character count is the byte count.
const TAG_PATTERN = /^[a-z0-9_-]{1,128}$/;
const ITEM_ID_PATTERN = /^[a-z0-9._/-]{1,128}$/;

/** The most subject ids {@link readHonourTallies} reads in one call. */
export const MAX_HONOUR_TALLY_READ_IDS = 1000;

/**
 * The subject id the People chain keys scores by, `blake2b-256` of:
 * - `DotNs`: `"honour/subject/dotns:" ++ name`
 * - `Tag`: `"honour/subject/tag:" ++ tag`
 * - `Item`: `"honour/subject/item:" ++ scope ++ "/" ++ id`
 *
 * Fails with {@link ReputationInputError} for a tag or item id the host does
 * not vote on: not 1 to 128 bytes, or with characters outside `a-z`, `0-9`,
 * `-`, `_` (tag) or `a-z`, `0-9`, `-`, `.`, `_`, `/` (item id).
 */
export function honourSubjectId(subject: HonourSubject): Result<SubjectId, ReputationError> {
    try {
        return ok(hashSubject(buildSubjectPreimage(subject)));
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

function buildSubjectPreimage(subject: HonourSubject): string {
    const kind: string = subject.tag;
    switch (subject.tag) {
        case "DotNs":
            return DOTNS_PREFIX + subject.value;
        case "Tag":
            checkSubjectText(subject.value, TAG_PATTERN, "Honour tag", "a-z, 0-9, -, _");
            return TAG_PREFIX + subject.value;
        case "Item": {
            const { scope, id } = subject.value;
            checkSubjectText(id, ITEM_ID_PATTERN, "Honour item id", "a-z, 0-9, -, ., _, /");
            return `${ITEM_PREFIX}${scope}/${id}`;
        }
        default: {
            const unknown: never = subject;
            throw new ReputationInputError(`Unknown Honour subject kind: ${kind}`, {
                cause: unknown,
            });
        }
    }
}

function checkSubjectText(text: string, pattern: RegExp, label: string, charset: string): void {
    if (!pattern.test(text)) {
        throw new ReputationInputError(
            `${label} must be 1 to 128 bytes of ${charset}: ${JSON.stringify(text)}`,
        );
    }
}

function hashSubject(preimage: string): SubjectId {
    return `0x${bytesToHex(blake2b256(utf8ToBytes(preimage)))}`;
}

export interface HonourSnapshot {
    blockHash: string;
    blockNumber: number;
}

/** @internal Shared with `honour-counts.ts`; not exported from the package. */
export interface FinalizedBlocks {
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

export function checkSubjectId(subjectId: SubjectId): void {
    if (typeof subjectId !== "string" || !HASH_32.test(subjectId)) {
        throw new ReputationInputError("Subject ID must contain 32 bytes of hexadecimal data");
    }
}

export async function readFinalizedSnapshot(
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

export function checkSnapshot(at: HonourSnapshot): HonourSnapshot {
    if (!validSnapshot(at)) {
        throw new ReputationInputError("Snapshot must contain a block hash and block number");
    }
    return { ...at };
}

export function toTally(
    subjectId: SubjectId,
    rawScore: unknown,
    snapshot: HonourSnapshot,
): HonourTally {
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
export function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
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
