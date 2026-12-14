// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { blake2b256, bytesToHex, utf8ToBytes } from "@parity/product-sdk-utils";
import { err, normalizeError, ok, type Result } from "@parity/result";
import type { ProductId } from "@parity/truapi";
import { ReputationDecodeError, ReputationError, ReputationInputError } from "./errors.js";
import {
    abortable,
    readHonourStorage,
    type ScoreEntry,
    toScore,
    type HonourUntypedChain,
    untypedClient,
} from "./honour-storage.js";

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

/**
 * A client whose generated descriptors list `Honour.Tally`, read typed: the
 * shape `HonourChain` had in 0.3.0. It reads only runtimes that keep `Tally`;
 * a client with `raw.individuality.getUnsafeApi` and `rawQuery` reads runtimes
 * that count votes too.
 */
export interface HonourTypedChain extends FinalizedBlocks {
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

/** {@link HonourTypedChain} for a page of subjects: the shape `HonourTalliesChain` had in 0.3.0. */
export interface HonourTypedTalliesChain extends FinalizedBlocks {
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

/**
 * The part of a People chain client that {@link readHonourTally} uses. A
 * chain client fits: its `raw.individuality` reads every runtime, untyped.
 */
export type HonourChain = HonourUntypedChain | HonourTypedChain;

/** The part of a People chain client that {@link readHonourTallies} uses. */
export type HonourTalliesChain = HonourUntypedChain | HonourTypedTalliesChain;

export interface ReadHonourTallyOptions {
    at?: "finalized" | HonourSnapshot;
    signal?: AbortSignal;
}

export interface HonourTally {
    subjectId: SubjectId;
    score: number;
    /**
     * Whether the chain holds an entry for the subject: its `Honour.Tally`
     * entry, or its `Honour.Counts` entry on a runtime that counts votes. A
     * missing entry has the default score, -1.
     */
    hasStoredTally: boolean;
    at: HonourSnapshot;
}

const HASH_32 = /^0x[0-9a-fA-F]{64}$/;

/**
 * Read a subject's score at one block. See {@link readHonourTallies} for
 * where it comes from on each runtime.
 */
export async function readHonourTally(
    chain: HonourChain,
    subjectId: SubjectId,
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourTally, ReputationError>> {
    const read = await readTallies(chain, [subjectId], options, (at, signal) =>
        (chain as HonourTypedChain).individuality.query.Honour.Tally.getValue(subjectId, {
            at,
            signal,
        }).then((score) => [score]),
    );
    return read.ok ? ok(read.value[0]) : read;
}

/**
 * Read the scores of `subjectIds`, at most {@link MAX_HONOUR_TALLY_READ_IDS},
 * at one block, in their order. A subject without an entry has the pallet's
 * default score, -1.
 *
 * The runtime's metadata at that block decides where a score comes from. A
 * runtime that keeps `Honour.Tally` stores it there. A runtime that counts
 * votes in `Honour.Counts` instead derives it as `up - down - 1`, saturating
 * at the bounds of an i32. Until pallet-honour has counted the votes of the
 * upgrade to such a runtime into `Counts` (its storage version reaches 2), the
 * scores fail with {@link ReputationUnavailableError}: at the block that sets
 * the new code, and while its counting migration runs.
 */
export async function readHonourTallies(
    chain: HonourTalliesChain,
    subjectIds: SubjectId[],
    options: ReadHonourTallyOptions = {},
): Promise<Result<HonourTally[], ReputationError>> {
    return readTallies(chain, subjectIds, options, (at, signal) =>
        (chain as HonourTypedTalliesChain).individuality.query.Honour.Tally.getValues(
            subjectIds.map((subjectId) => [subjectId]),
            { at, signal },
        ),
    );
}

/**
 * The scores of `subjectIds` at the snapshot `options` picks: read untyped
 * when the client allows it, or through `typedQuery` from `Honour.Tally`.
 */
async function readTallies(
    chain: FinalizedBlocks,
    subjectIds: SubjectId[],
    options: ReadHonourTallyOptions,
    typedQuery: (at: string, signal?: AbortSignal) => Promise<unknown[]>,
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
        const client = untypedClient(chain);
        const untyped = client
            ? await readHonourStorage(client, subjectIds, snapshot, signal, {
                  scores: true,
                  counts: false,
              })
            : undefined;
        let scores: ScoreEntry[];
        if (untyped) {
            scores = untyped.scores as ScoreEntry[];
        } else if (hasTypedTally(chain)) {
            scores = typedScores(
                subjectIds,
                await abortable(typedQuery(snapshot.blockHash, signal), signal),
            );
        } else {
            throw new ReputationInputError(
                "The chain client reads Honour neither untyped, through a polkadot-api 3 raw client, nor through individuality.query.Honour.Tally",
            );
        }
        signal?.throwIfAborted();
        return ok(scores.map((score) => ({ ...score, at: snapshot })));
    } catch (cause) {
        return err(normalizeError(cause, ReputationError));
    }
}

function hasTypedTally(chain: object): boolean {
    const { individuality } = chain as {
        individuality?: { query?: { Honour?: { Tally?: unknown } } };
    };
    return individuality?.query?.Honour?.Tally != null;
}

function typedScores(subjectIds: SubjectId[], rawScores: unknown): ScoreEntry[] {
    if (!Array.isArray(rawScores) || rawScores.length !== subjectIds.length) {
        throw new ReputationDecodeError("Honour tally read must return one score per subject");
    }
    return subjectIds.map((subjectId, index) => toScore(subjectId, rawScores[index]));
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
