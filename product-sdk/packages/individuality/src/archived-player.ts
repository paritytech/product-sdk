// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `Game.ArchivedPlayers`: the players the game set aside when their score fell to
 * zero.
 *
 * An archived player has no `Game.Players` record, so every read of that map
 * reports them as if they had never signed up. They keep their score record and
 * their attendance history, no game counts them absent, and a sign-up brings them
 * back. After `Game.NonPlayingKickoutTime` blocks anyone can remove them with
 * `Game.kickout`, which ends a recognized player's personhood for good.
 *
 * ```ts
 * const read = await readArchivedPlayer(chain, {
 *     player: { tag: "Account", accountAddress },
 * });
 * if (read.ok && read.value.archived?.tag === "Kickable") {
 *     const { kickoutAfter } = read.value.archived;
 *     console.log(kickoutAfter - read.value.at.blockNumber, "blocks to come back in");
 * }
 * ```
 */
import { err, ok, type Result } from "@parity/result";
import {
    IndividualityDecodeError,
    normalizeChainError,
    readConstant,
    type ProductIndividualityError,
} from "./errors.js";
import { readAt, readPinned, type PinnedChain, type ReadAt } from "./pinned.js";
import { playerKey, type PlayerKey } from "./player-key.js";
import type { AirdropRegistrant } from "./airdrop-types.js";
import type { BlockAt, FinalizedSnapshot } from "./types.js";

/** A `Game.ArchivedPlayers` value as PAPI decodes it. */
export interface RawArchivedPlayer {
    type: string;
    value: { first_game: number; archived_since?: number };
}

/**
 * The entry and the constant {@link readArchivedPlayer} reads. Matched by hand
 * against the paseo, previewnet and devnet descriptors on 2026-12-22:
 *
 * ```
 * Game.ArchivedPlayers:       StorageDescriptor<[Key: AccountOrPerson], Enum<{
 *                                 Kickable: { first_game, archived_since }, Unkickable: { first_game }
 *                             }>, true, never>
 * Game.NonPlayingKickoutTime: PlainDescriptor<number>
 * ```
 */
export interface ArchivedPlayersChain extends PinnedChain {
    individuality: {
        query: {
            Game: {
                ArchivedPlayers: {
                    getValue: (
                        key: PlayerKey,
                        options: ReadAt,
                    ) => Promise<RawArchivedPlayer | undefined>;
                };
            };
        };
        constants: {
            Game: {
                NonPlayingKickoutTime(): Promise<number>;
            };
        };
    };
}

/** An archived player's record. */
export type ArchivedPlayer =
    /**
     * Anyone can remove them once the chain is past `kickoutAfter`.
     *
     * @param firstGame - index of the first game they played.
     * @param archivedSince - block they were archived at.
     * @param kickoutAfter - last block that still refuses `Game.kickout`.
     */
    | { tag: "Kickable"; firstGame: number; archivedSince: number; kickoutAfter: number }
    /** Externally recognized: the chain never removes them. */
    | { tag: "Unkickable"; firstGame: number };

/** Options for {@link readArchivedPlayer}. */
export interface ReadArchivedPlayerOptions {
    /**
     * The key to look up. One person is keyed by account and, once recognized, by
     * alias, and only the key they played under holds a record.
     */
    player: AirdropRegistrant;
    /** The block to read at. Defaults to the latest finalized one. */
    at?: BlockAt;
    signal?: AbortSignal;
}

/** What {@link readArchivedPlayer} answers. */
export interface ArchivedPlayerResult {
    at: FinalizedSnapshot;
    /** `null` when the player is not archived: they are playing, or never signed up. */
    archived: ArchivedPlayer | null;
}

/** Read whether a player is archived, and from which block they can be removed. */
export async function readArchivedPlayer(
    chain: ArchivedPlayersChain,
    options: ReadArchivedPlayerOptions,
): Promise<Result<ArchivedPlayerResult, ProductIndividualityError>> {
    try {
        return ok(await runArchivedPlayerRead(chain, options));
    } catch (cause) {
        return err(await normalizeChainError(cause, chain));
    }
}

/** Throws; {@link readArchivedPlayer} owns the `Result` boundary. */
async function runArchivedPlayerRead(
    chain: ArchivedPlayersChain,
    options: ReadArchivedPlayerOptions,
): Promise<ArchivedPlayerResult> {
    return readPinned(chain, options.signal, options.at, async (snapshot) => {
        const { query, constants } = chain.individuality;
        const [raw, kickoutTime] = await Promise.all([
            query.Game.ArchivedPlayers.getValue(
                playerKey(options.player),
                readAt(snapshot, options.signal),
            ),
            readConstant("Game.NonPlayingKickoutTime", () =>
                constants.Game.NonPlayingKickoutTime(),
            ),
        ]);
        return {
            at: snapshot,
            archived: raw === undefined ? null : toArchivedPlayer(raw, kickoutTime),
        };
    });
}

function toArchivedPlayer(raw: RawArchivedPlayer, kickoutTime: number): ArchivedPlayer {
    const { first_game: firstGame, archived_since: archivedSince } = raw.value;
    if (raw.type === "Unkickable") {
        return { tag: "Unkickable", firstGame };
    }
    if (raw.type !== "Kickable" || archivedSince === undefined) {
        throw new IndividualityDecodeError("unknown archived player variant");
    }
    // The pallet asks for `now > archived_since + NonPlayingKickoutTime`.
    return {
        tag: "Kickable",
        firstGame,
        archivedSince,
        kickoutAfter: archivedSince + kickoutTime,
    };
}

if (import.meta.vitest) {
    const { describe, expect, test } = import.meta.vitest;
    const { unwrapOk } = await import("@parity/result");

    const BLOCK = { hash: `0x${"aa".repeat(32)}`, number: 900 };
    const ACCOUNT = "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY";
    const player = { tag: "Account", accountAddress: ACCOUNT } as const;

    function fakeChain(raw?: RawArchivedPlayer) {
        const reads: unknown[] = [];
        const chain: ArchivedPlayersChain = {
            raw: {
                individuality: {
                    getFinalizedBlock: async () => BLOCK,
                    getBestBlocks: async () => [BLOCK],
                },
            },
            individuality: {
                query: {
                    Game: {
                        ArchivedPlayers: {
                            getValue: async (key, options) => {
                                reads.push([key, options.at]);
                                return raw;
                            },
                        },
                    },
                },
                constants: { Game: { NonPlayingKickoutTime: async () => 100 } },
            },
        };
        return { chain, reads };
    }

    describe("readArchivedPlayer", () => {
        test("adds the kickout time to the block a player was archived at", async () => {
            const { chain, reads } = fakeChain({
                type: "Kickable",
                value: { first_game: 3, archived_since: 850 },
            });
            expect(unwrapOk(await readArchivedPlayer(chain, { player }))).toEqual({
                at: { blockHash: BLOCK.hash, blockNumber: 900 },
                archived: { tag: "Kickable", firstGame: 3, archivedSince: 850, kickoutAfter: 950 },
            });
            expect(reads).toEqual([[{ type: "Account", value: ACCOUNT }, BLOCK.hash]]);
        });

        test("an externally recognized player has no kickout block", async () => {
            const { chain } = fakeChain({ type: "Unkickable", value: { first_game: 3 } });
            expect(unwrapOk(await readArchivedPlayer(chain, { player })).archived).toEqual({
                tag: "Unkickable",
                firstGame: 3,
            });
        });

        test("a player who is not archived is null on the ok channel", async () => {
            expect(
                unwrapOk(await readArchivedPlayer(fakeChain().chain, { player })).archived,
            ).toBeNull();
        });

        test("reads at the block the caller pinned", async () => {
            const { chain, reads } = fakeChain();
            const at = { blockHash: `0x${"bb".repeat(32)}`, blockNumber: 7 };
            expect(unwrapOk(await readArchivedPlayer(chain, { player, at })).at).toEqual(at);
            expect(reads).toEqual([[{ type: "Account", value: ACCOUNT }, at.blockHash]]);
        });

        test("a variant from a later runtime is a decode error", async () => {
            const { chain } = fakeChain({ type: "Frozen", value: { first_game: 3 } });
            const result = await readArchivedPlayer(chain, { player });
            expect(result.ok ? null : result.error).toBeInstanceOf(IndividualityDecodeError);
        });
    });
}
