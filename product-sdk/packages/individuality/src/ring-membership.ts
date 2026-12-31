// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Where a member key stands with a personhood ring, and whether a proof under it
 * can verify yet.
 *
 * `Members.Members` alone does not answer that. The chain files a key in a ring as
 * `Included` first and builds the ring's root later, in batches, so a key can be
 * filed under a root that does not cover it. A proof under such a key fails with
 * nothing to tell it from a wrong key. This is the state a person is in right after
 * `Score.register`, whether they registered or resumed.
 *
 * ```ts
 * const read = await readRingMembership(chain, { ring: "people", memberKey });
 * if (read.ok && read.value.membership === "Included") {
 *     // a ring proof under this key verifies
 * }
 * ```
 */
import { err, ok, type Result } from "@parity/result";
import { bytesToHex } from "@parity/product-sdk-utils";
import {
    IndividualityDecodeError,
    normalizeChainError,
    ProductIndividualityError,
} from "./errors.js";
import { readAt, readPinned, type PinnedChain, type ReadAt } from "./pinned.js";
import { ringCollectionId } from "./rings.js";
import type { BlockAt, FinalizedSnapshot } from "./types.js";

/** Ring member keys are 32-byte Bandersnatch public keys. */
const MEMBER_KEY_BYTES = 32;

/** A `Members.Members` value as PAPI decodes it. Only `Included` carries a ring. */
export interface RawRingPosition {
    type: string;
    value?: unknown;
}

/** A `Members.RingKeysStatus` value, narrowed to the two counts. */
export interface RawRingKeysStatus {
    total: number;
    included: number;
}

/**
 * The two entries {@link readRingMembership} reads. Matched by hand against the
 * descriptors of every network on 2026-12-22:
 *
 * ```
 * Members.Members:        StorageDescriptor<[SizedHex<32>, SizedHex<32>], RingPosition, true, never>
 * Members.RingKeysStatus: StorageDescriptor<[SizedHex<32>, number], { total, included, immutable_since }, false, never>
 * ```
 */
export interface RingMembershipChain extends PinnedChain {
    individuality: {
        query: {
            Members: {
                /** Keyed by collection id then member key, both 32-byte hex. */
                Members: {
                    getValue(
                        collection: string,
                        key: string,
                        options: ReadAt,
                    ): Promise<RawRingPosition | undefined>;
                };
                RingKeysStatus: {
                    getValue(
                        collection: string,
                        ring: number,
                        options: ReadAt,
                    ): Promise<RawRingKeysStatus>;
                };
            };
        };
    };
}

/**
 * A key's standing with a ring:
 *
 * - `NotAMember`: the ring does not hold the key.
 * - `Onboarding`: queued, with no ring assigned yet.
 * - `AwaitingRoot`: filed in a ring whose root does not cover it yet.
 * - `Included`: covered by the ring's root, so a proof under it verifies.
 * - `Suspended`: removed from the ring by a suspension.
 *
 * `Onboarding` and `AwaitingRoot` pass by themselves: the chain builds the ring.
 */
export type RingMembership =
    | "NotAMember"
    | "Onboarding"
    | "AwaitingRoot"
    | "Included"
    | "Suspended";

/** Options for {@link readRingMembership}. */
export interface ReadRingMembershipOptions {
    /** `people` for personhood, `people-lite` for lite personhood. */
    ring: "people" | "people-lite";
    /** The 32-byte member key, as `registerRingVrfKey` returns it for that ring. */
    memberKey: Uint8Array;
    /** The block to read at. Defaults to the latest finalized one. */
    at?: BlockAt;
    signal?: AbortSignal;
}

/** What {@link readRingMembership} answers. */
export interface RingMembershipResult {
    at: FinalizedSnapshot;
    membership: RingMembership;
}

/** Read where a member key stands with a personhood ring, at one pinned block. */
export async function readRingMembership(
    chain: RingMembershipChain,
    options: ReadRingMembershipOptions,
): Promise<Result<RingMembershipResult, ProductIndividualityError>> {
    try {
        return ok(await runRingMembershipRead(chain, options));
    } catch (cause) {
        return err(await normalizeChainError(cause, chain));
    }
}

/** Throws; {@link readRingMembership} owns the `Result` boundary. */
async function runRingMembershipRead(
    chain: RingMembershipChain,
    options: ReadRingMembershipOptions,
): Promise<RingMembershipResult> {
    if (options.memberKey.length !== MEMBER_KEY_BYTES) {
        throw new ProductIndividualityError(`member key must be ${MEMBER_KEY_BYTES} bytes`);
    }
    const collection = `0x${bytesToHex(ringCollectionId(options.ring))}`;
    const key = `0x${bytesToHex(options.memberKey)}`;

    return readPinned(chain, options.signal, options.at, async (snapshot) => {
        const at = readAt(snapshot, options.signal);
        const { Members, RingKeysStatus } = chain.individuality.query.Members;
        const position = await Members.getValue(collection, key, at);

        switch (position?.type) {
            case undefined:
                return { at: snapshot, membership: "NotAMember" };
            case "Onboarding":
            case "Suspended":
                return { at: snapshot, membership: position.type };
            case "Included": {
                const slot = toRingSlot(position.value);
                const status = await RingKeysStatus.getValue(collection, slot.ring, at);
                const membership = isCovered(slot, status) ? "Included" : "AwaitingRoot";
                return { at: snapshot, membership };
            }
            default:
                throw new IndividualityDecodeError("unknown ring position variant");
        }
    });
}

interface RingSlot {
    ring: number;
    page: number;
    position: number;
}

function toRingSlot(value: unknown): RingSlot {
    const { ring_index, ring_page, ring_position } = (value ?? {}) as Record<string, unknown>;
    if (
        typeof ring_index !== "number" ||
        typeof ring_page !== "number" ||
        typeof ring_position !== "number"
    ) {
        throw new IndividualityDecodeError("ring position does not name a slot");
    }
    return { ring: ring_index, page: ring_page, position: ring_position };
}

/**
 * The root covers the first `included` keys of a ring. `ring_position` counts
 * within a page, so it compares with `included` on the first page only. On a later
 * page the key counts as covered once the whole ring is. The personhood rings fit
 * one page on every network today.
 */
function isCovered(slot: RingSlot, status: RawRingKeysStatus): boolean {
    if (status.included >= status.total) return status.total > 0;
    return slot.page === 0 && slot.position < status.included;
}

if (import.meta.vitest) {
    const { describe, expect, test } = import.meta.vitest;
    const { unwrapOk } = await import("@parity/result");

    const BLOCK = { hash: `0x${"aa".repeat(32)}`, number: 900 };
    const memberKey = new Uint8Array(32).fill(7);

    function fakeChain(position?: RawRingPosition, status = { total: 0, included: 0 }) {
        const reads: unknown[] = [];
        const chain: RingMembershipChain = {
            raw: {
                individuality: {
                    getFinalizedBlock: async () => BLOCK,
                    getBestBlocks: async () => [BLOCK],
                },
            },
            individuality: {
                query: {
                    Members: {
                        Members: {
                            getValue: async (collection, key, options) => {
                                reads.push(["Members", collection, key, options.at]);
                                return position;
                            },
                        },
                        RingKeysStatus: {
                            getValue: async (collection, ring, options) => {
                                reads.push(["RingKeysStatus", collection, ring, options.at]);
                                return status;
                            },
                        },
                    },
                },
            },
        };
        return { chain, reads };
    }

    const slot = (ring_page: number, ring_position: number): RawRingPosition => ({
        type: "Included",
        value: { ring_index: 2, ring_page, ring_position },
    });

    const membershipOf = async (position?: RawRingPosition, status?: RawRingKeysStatus) =>
        unwrapOk(
            await readRingMembership(fakeChain(position, status).chain, {
                ring: "people",
                memberKey,
            }),
        ).membership;

    describe("readRingMembership", () => {
        test("a key outside a ring needs no second read", async () => {
            expect(await membershipOf()).toBe("NotAMember");
            expect(await membershipOf({ type: "Onboarding", value: {} })).toBe("Onboarding");
            expect(await membershipOf({ type: "Suspended" })).toBe("Suspended");
        });

        test("a filed key is included only once the root covers its position", async () => {
            expect(await membershipOf(slot(0, 4), { total: 9, included: 4 })).toBe("AwaitingRoot");
            expect(await membershipOf(slot(0, 4), { total: 9, included: 5 })).toBe("Included");
        });

        test("a ring that was never built, or is being rebuilt, covers nothing", async () => {
            expect(await membershipOf(slot(0, 0), { total: 1, included: 0 })).toBe("AwaitingRoot");
        });

        test("a position on a later page is not compared with the ring's count", async () => {
            // Position 0 of page 1 is not the ring's first key.
            expect(await membershipOf(slot(1, 0), { total: 600, included: 100 })).toBe(
                "AwaitingRoot",
            );
            expect(await membershipOf(slot(1, 0), { total: 600, included: 600 })).toBe("Included");
        });

        test("reads the named ring's collection, both entries at one block", async () => {
            const { chain, reads } = fakeChain(slot(0, 0), { total: 1, included: 1 });
            await readRingMembership(chain, { ring: "people-lite", memberKey });
            const collection = `0x${bytesToHex(ringCollectionId("people-lite"))}`;
            expect(reads).toEqual([
                ["Members", collection, `0x${"07".repeat(32)}`, BLOCK.hash],
                ["RingKeysStatus", collection, 2, BLOCK.hash],
            ]);
        });

        test("a key of the wrong width fails before any round trip", async () => {
            const { chain, reads } = fakeChain();
            const result = await readRingMembership(chain, {
                ring: "people",
                memberKey: new Uint8Array(33),
            });
            expect([result.ok, reads]).toEqual([false, []]);
        });

        test("a variant or a slot this package does not know is a decode error", async () => {
            for (const position of [{ type: "Frozen" }, { type: "Included", value: {} }]) {
                const result = await readRingMembership(fakeChain(position).chain, {
                    ring: "people",
                    memberKey,
                });
                expect(result.ok ? null : result.error).toBeInstanceOf(IndividualityDecodeError);
            }
        });
    });
}
