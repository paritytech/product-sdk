// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The game calls a signed-up player makes besides signing up: reporting on the
 * co-players of a finished game, sitting out one game they signed up for, and leaving
 * the game for good.
 *
 * Each returns the PAPI transaction unsigned, as `claimPrizeTx` does, so submission
 * stays with `@parity/product-sdk-tx`. Each accepts the score participant origin, which
 * is how a player acts without paying a fee or holding any balance:
 *
 * ```ts
 * import { submitAndWatch } from "@parity/product-sdk-tx";
 * import { reportTx, withScoreParticipant } from "@parity/product-sdk-individuality";
 *
 * const tx = reportTx(chain, { fullReport: [["Person", "NotPerson"], ["Person"]] });
 * await submitAndWatch(tx, withScoreParticipant(signer));
 * ```
 *
 * A returning player signs up again under the same origin, see `signUpWithAccountTx`.
 */
import { Enum } from "polkadot-api";
import { ProductIndividualityError } from "./errors.js";

/** The judgement of one co-player, who either attended as a person or did not. */
export type ReportVote = "Person" | "NotPerson";

/** A vote as the pallet `Report` enum takes it. */
export type RawReportVote =
    | { type: "Person"; value: undefined }
    | { type: "NotPerson"; value: undefined };

/**
 * Structural, so a test double satisfies it. Matched by hand against the paseo
 * descriptors on 2026-09-25:
 *
 * ```
 * Game.report:   TxDescriptor<{ full_report: Array<Array<Enum<{ Person, NotPerson }>>> }>
 * Game.offboard: TxDescriptor<undefined>
 * ```
 */
export interface ReportChain<Tx = unknown> {
    individuality: {
        tx: {
            Game: {
                report(args: { full_report: RawReportVote[][] }): Tx;
                offboard(): Tx;
            };
        };
    };
}

/** Options for {@link reportTx}. */
export interface ReportOptions {
    /**
     * One entry per round of the game, exactly `rounds` of them. Each holds a vote per
     * co-player in the group of the reporter that round, in group order, which is
     * ascending player index, with the reporter left out. A round that does not match
     * the real group fails with `Game.InvalidReport`.
     */
    fullReport: readonly (readonly ReportVote[])[];
}

/**
 * Build `Game.report`, unsigned.
 *
 * Only valid while the game is in `Reporting`. Each `Person` vote awards the attestee
 * a claim credit on the spot, and the call fails with `Game.CreditCapacityExhausted`
 * before recording anything when there is no room for them. `Pays::No` on success.
 *
 * @throws ProductIndividualityError on a vote that is neither `Person` nor `NotPerson`.
 */
export function reportTx<Tx>(chain: ReportChain<Tx>, options: ReportOptions): Tx {
    return chain.individuality.tx.Game.report({
        full_report: options.fullReport.map((round) => round.map(toRawVote)),
    });
}

/**
 * Build `Game.offboard`, unsigned.
 *
 * Only valid between games, or during registration for a player who has not signed
 * up for that game. Offboarding a `Recognized` player suspends their personhood for
 * good: playing as a person again takes a new personal id with a new key.
 */
export function offboardTx<Tx>(chain: ReportChain<Tx>): Tx {
    return chain.individuality.tx.Game.offboard();
}

/**
 * `Game.unregister`, apart from {@link ReportChain} because People runtimes before
 * individuality-community#254 do not have the call. Matched by hand against the
 * previewnet descriptors on 2026-12-22:
 *
 * ```
 * Game.unregister: TxDescriptor<undefined>
 * ```
 */
export interface UnregisterChain<Tx = unknown> {
    individuality: {
        tx: {
            Game: {
                unregister(): Tx;
            };
        };
    };
}

/**
 * Build `Game.unregister`, unsigned: sit out the game the player is signed up for,
 * and stay a player.
 *
 * Only valid while that game takes registrations. **It costs what a missed game
 * costs**: the game counts the player as absent, so it can suspend a member (see
 * `nextAbsenceSuspends`). It is final for that game: the chain takes no second
 * sign-up until the game ends. The prize draw entries stay.
 *
 * Unlike `Game.report`, it pays its fee. Under the score participant origin that
 * spends the account's allowance, so its next call has to wait for it to recover.
 */
export function unregisterTx<Tx>(chain: UnregisterChain<Tx>): Tx {
    return chain.individuality.tx.Game.unregister();
}

function toRawVote(vote: ReportVote): RawReportVote {
    if (vote !== "Person" && vote !== "NotPerson") {
        throw new ProductIndividualityError("a report vote must be Person or NotPerson");
    }
    return Enum(vote);
}

if (import.meta.vitest) {
    const { describe, expect, test } = import.meta.vitest;
    const { decAnyMetadata, unifyMetadata } = await import("@polkadot-api/substrate-bindings");
    const { getChecksumBuilder, getDynamicBuilder, getLookupFn } = await import(
        "@polkadot-api/metadata-builders"
    );
    const { DESCRIPTOR_PEOPLE_RUNTIMES } = await import("./metadata-harness.js");

    /**
     * The pinned People runtimes whose Game pallet has a `report` call, each
     * with its call builder and a chain that encodes calls with it, the way
     * PAPI would. Throws when none has the call.
     */
    const GAME_RUNTIMES = DESCRIPTOR_PEOPLE_RUNTIMES.flatMap(({ network, metadata }) => {
        const lookup = getLookupFn(unifyMetadata(decAnyMetadata(metadata)));
        // null when the runtime has no Game pallet or no report call.
        if (getChecksumBuilder(lookup).buildCall("Game", "report") === null) return [];
        const builder = getDynamicBuilder(lookup);
        const encodeCall = (name: string, args: unknown) => {
            const { codec, location } = builder.buildCall("Game", name);
            return Uint8Array.from([...location, ...codec.enc(args)]);
        };
        const chain: ReportChain<Uint8Array> = {
            individuality: {
                tx: {
                    Game: {
                        report: (args) => encodeCall("report", args),
                        offboard: () => encodeCall("offboard", {}),
                    },
                },
            },
        };
        return [{ network, builder, chain }];
    });
    if (GAME_RUNTIMES.length === 0) {
        throw new Error("the pinned People runtimes do not have a Game.report call");
    }

    function recordingChain() {
        const reports: Array<{ full_report: RawReportVote[][] }> = [];
        const chain: ReportChain<"tx"> = {
            individuality: {
                tx: {
                    Game: {
                        report: (args) => {
                            reports.push(args);
                            return "tx";
                        },
                        offboard: () => "tx",
                    },
                },
            },
        };
        return { chain, reports };
    }

    describe("reportTx", () => {
        test.each(GAME_RUNTIMES)(
            "two-round report round trip through $network call codec",
            ({ builder, chain }) => {
                const { codec, location } = builder.buildCall("Game", "report");
                const bytes = reportTx(chain, {
                    fullReport: [["Person", "NotPerson"], ["NotPerson"]],
                });
                expect([
                    Array.from(bytes.slice(0, location.length)),
                    codec.dec(bytes.slice(location.length)),
                ]).toEqual([
                    Array.from(location),
                    {
                        full_report: [
                            [
                                { type: "Person", value: undefined },
                                { type: "NotPerson", value: undefined },
                            ],
                            [{ type: "NotPerson", value: undefined }],
                        ],
                    },
                ]);
            },
        );

        test("keeps the order of rounds and of votes within a round", () => {
            const { chain, reports } = recordingChain();
            reportTx(chain, { fullReport: [["NotPerson", "Person"], ["Person"]] });
            expect(reports).toEqual([
                {
                    full_report: [
                        [
                            { type: "NotPerson", value: undefined },
                            { type: "Person", value: undefined },
                        ],
                        [{ type: "Person", value: undefined }],
                    ],
                },
            ]);
        });

        test("rejects a vote the pallet has no variant for", () => {
            const { chain } = recordingChain();
            expect(() => reportTx(chain, { fullReport: [["person" as ReportVote]] })).toThrow(
                ProductIndividualityError,
            );
        });
    });

    describe("offboardTx", () => {
        test.each(GAME_RUNTIMES)("bare offboard call on $network runtime", ({ builder, chain }) => {
            expect(offboardTx(chain)).toEqual(
                Uint8Array.from(builder.buildCall("Game", "offboard").location),
            );
        });
    });

    describe("unregisterTx", () => {
        const runtimes = DESCRIPTOR_PEOPLE_RUNTIMES.flatMap(({ network, metadata }) => {
            const lookup = getLookupFn(unifyMetadata(decAnyMetadata(metadata)));
            // null on a runtime from before individuality-community#254.
            if (getChecksumBuilder(lookup).buildCall("Game", "unregister") === null) return [];
            return [{ network, call: getDynamicBuilder(lookup).buildCall("Game", "unregister") }];
        });

        test("some pinned runtime has the call", () => {
            expect(runtimes).not.toHaveLength(0);
        });

        test.each(runtimes)("takes no arguments on $network", ({ call }) => {
            const chain: UnregisterChain<Uint8Array> = {
                individuality: { tx: { Game: { unregister: () => call.codec.enc({}) } } },
            };
            expect(unregisterTx(chain)).toHaveLength(0);
        });
    });
}
