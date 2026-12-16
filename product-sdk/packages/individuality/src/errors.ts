// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-individuality`.
 *
 * `readPersonhoodState` returns a `Result`, so these arrive on the `err`
 * channel rather than as throws. There are three kinds:
 *
 * - {@link IndividualityDecodeError}, when the chain returns a shape the
 *   descriptor says is impossible.
 * - {@link IndividualityChainEntryError}, when the chain or its descriptors lack
 *   an entry the call reads, with the entry and the network.
 * - {@link ProductIndividualityError} itself, carrying any other failure as its
 *   `cause`: an unreachable node, an aborted signal, or the pinned block leaving
 *   the follower's window mid-read.
 *
 * A username nobody owns is neither. It is a successful answer and travels on
 * the `ok` channel as a `PersonhoodResult`.
 *
 * Narrow with `isErrorOf(e, IndividualityDecodeError)` from `@parity/result`, or
 * recognise any SDK error with `isSdkError(e)` from
 * `@parity/product-sdk-errors`.
 */
import { type Environment, environmentOfGenesis } from "@parity/product-sdk-descriptors/stacks";
import {
    type ChainEntryFailure,
    type SdkError,
    parseChainEntryError,
} from "@parity/product-sdk-errors";
import { normalizeError } from "@parity/result";

/**
 * Base class for errors raised by `@parity/product-sdk-individuality`.
 *
 * Implements the cross-package {@link SdkError} marker so `isSdkError(e)` also
 * recognizes it.
 */
export class ProductIndividualityError extends Error implements SdkError {
    readonly isSdkError = true as const;
    readonly source = "individuality";

    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "ProductIndividualityError";
    }
}

/**
 * A raw storage value did not match the shape the descriptor promised — an
 * unknown `streak` or `recognition` variant, or a malformed grace ratio.
 *
 * **Messages must be fixed strings.** Never interpolate a decoded value into
 * one: the values here describe a person's chain state, and an error message
 * is the least controlled place they can end up. The variant that failed is
 * identifiable from the message text alone.
 */
export class IndividualityDecodeError extends ProductIndividualityError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "IndividualityDecodeError";
    }
}

/**
 * Building an origin-modifying transaction extension — `AsPerson` or its
 * lite-personhood peer `PeopleLiteAuth` — failed.
 *
 * Raised when the chain does not declare the extension, declares a pipeline
 * version this package cannot encode, or when a value does not survive a round
 * trip through the chain's own codec.
 *
 * Unlike {@link IndividualityDecodeError} this one is thrown, not returned: it
 * happens inside a PAPI 3 `TxCreator`, where the only channel available is
 * the exception PAPI already surfaces on the transaction's error path.
 *
 * **Never interpolate a proof, a context or an alias into the message.** Those
 * are pseudonymous identity, and an error string is the least controlled place
 * they can end up. An extension identifier or a version number is fine.
 */
export class AsPersonError extends ProductIndividualityError {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "AsPersonError";
    }
}

/**
 * An entry a call reads is missing on the chain passed in: its runtime does not
 * run the pallet, as Polkadot People runs no `Game` or `Score`, or its
 * descriptors lack it. The message states which, with the entry and the network.
 */
export class IndividualityChainEntryError extends ProductIndividualityError {
    /** The entry in PAPI's message, such as `Game.GameIndex`, or `null` when it has none. */
    readonly entry: string | null;
    /** The SDK environment whose People chain this is, such as `polkadot`, or `null` when none is. */
    readonly network: Environment | null;
    /** The name the chain's spec reports, such as `Polkadot People`, or `null` when the client reports none. */
    readonly chainName: string | null;

    constructor(failure: ChainEntryFailure, chain: PeopleChainIdentity, options?: ErrorOptions) {
        const subject =
            failure.entry === null
                ? "An entry this call reads"
                : `${failure.kind} entry ${failure.entry}`;
        const where =
            chain.network !== null
                ? `the ${chain.network} People chain`
                : (chain.chainName ?? "this People chain");
        super(
            failure.reason === "absent"
                ? `${subject} does not exist in the runtime of ${where}, so this call is not available on that network.`
                : `${subject} is absent from the descriptors used for ${where}, or its shape differs from that chain's runtime. Use that network's own descriptors.`,
            options,
        );
        this.name = "IndividualityChainEntryError";
        this.entry = failure.entry;
        this.network = chain.network;
        this.chainName = chain.chainName;
    }
}

/** Which People chain an error is about, as far as the client reports it. */
export interface PeopleChainIdentity {
    network: Environment | null;
    chainName: string | null;
}

/**
 * `read()`, a constant read. polkadot-api reads the constant of a pallet the
 * runtime lacks as a property of `undefined`, so that `TypeError` becomes its
 * own "Runtime entry Constant(entry) not found" error, which the parser reads.
 */
export async function readConstant<T>(entry: string, read: () => Promise<T>): Promise<T> {
    try {
        return await read();
    } catch (cause) {
        if (cause instanceof TypeError) {
            throw new Error(`Runtime entry Constant(${entry}) not found`, { cause });
        }
        throw cause;
    }
}

/**
 * `cause` as this package's error: a PAPI error for an entry the chain cannot
 * use becomes an {@link IndividualityChainEntryError}, anything else goes
 * through `normalizeError`.
 */
export function normalizeIndividualityError(cause: unknown): ProductIndividualityError {
    if (cause instanceof ProductIndividualityError) return cause;
    const failure = parseChainEntryError(cause);
    return failure
        ? new IndividualityChainEntryError(failure, { network: null, chainName: null }, { cause })
        : normalizeError(cause, ProductIndividualityError);
}

/**
 * {@link normalizeIndividualityError}, with an entry error carrying the SDK
 * environment whose People genesis `chain`'s client has, and the name its chain
 * spec reports.
 */
export async function normalizeChainError(
    cause: unknown,
    chain: object,
): Promise<ProductIndividualityError> {
    if (cause instanceof ProductIndividualityError) return cause;
    const failure = parseChainEntryError(cause);
    if (!failure) return normalizeError(cause, ProductIndividualityError);
    const client = (chain as { raw?: { individuality?: unknown } }).raw?.individuality as
        | { getChainSpecData?: () => Promise<{ name: string; genesisHash: string }> }
        | undefined;
    const identity: PeopleChainIdentity = { network: null, chainName: null };
    try {
        const spec = await client?.getChainSpecData?.();
        if (spec) {
            identity.network = environmentOfGenesis("People", spec.genesisHash) ?? null;
            identity.chainName = spec.name || null;
        }
    } catch {
        // The network only adds to the message; the entry error is reported either way.
    }
    return new IndividualityChainEntryError(failure, identity, { cause });
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    const { STACK_GENESIS } = await import("@parity/product-sdk-descriptors/stacks");

    describe("normalizeChainError", () => {
        const absent = new Error("Runtime entry Storage(Game.GameIndex) not found");
        const peopleOf = (genesisHash: string, name = "Polkadot People") => ({
            raw: { individuality: { getChainSpecData: async () => ({ name, genesisHash }) } },
        });

        test("an entry the runtime lacks reports the entry and the SDK environment", async () => {
            const error = await normalizeChainError(
                absent,
                peopleOf(STACK_GENESIS.polkadot.People),
            );
            expect(error).toBeInstanceOf(IndividualityChainEntryError);
            expect(error.cause).toBe(absent);
            expect([
                (error as IndividualityChainEntryError).entry,
                (error as IndividualityChainEntryError).network,
            ]).toEqual(["Game.GameIndex", "polkadot"]);
            expect(error.message).toBe(
                "Storage entry Game.GameIndex does not exist in the runtime of the polkadot People chain, so this call is not available on that network.",
            );
        });

        test("a chain no environment matches is called by its chain spec name, as is", async () => {
            // A fork of Polkadot People has the same name, so the message must not add "People" again.
            const error = (await normalizeChainError(
                absent,
                peopleOf(`0x${"00".repeat(32)}`, "Polkadot People"),
            )) as IndividualityChainEntryError;
            expect([error.network, error.chainName, error.message]).toEqual([
                null,
                "Polkadot People",
                "Storage entry Game.GameIndex does not exist in the runtime of Polkadot People, so this call is not available on that network.",
            ]);
        });

        test("an empty chain spec name counts as none", async () => {
            const error = (await normalizeChainError(
                absent,
                peopleOf(`0x${"00".repeat(32)}`, ""),
            )) as IndividualityChainEntryError;
            expect([error.chainName, error.message]).toEqual([
                null,
                "Storage entry Game.GameIndex does not exist in the runtime of this People chain, so this call is not available on that network.",
            ]);
        });

        test("a descriptor that lacks the entry reports the descriptors as the cause", async () => {
            const error = await normalizeChainError(
                new Error("Incompatible runtime entry Tx(Game.report)"),
                {},
            );
            expect(error.message).toContain("Tx entry Game.report is absent from the descriptors");
            expect((error as IndividualityChainEntryError).network).toBeNull();
        });

        test("a read on a network without the pallet fails with the entry and the network", async () => {
            const { readCurrentGame } = await import("./game-read.js");
            const missing = (entry: string) => async () => {
                throw new Error(`Runtime entry Storage(Game.${entry}) not found`);
            };
            const block = { hash: `0x${"11".repeat(32)}`, number: 1 };
            const chain = {
                individuality: {
                    constants: {
                        Game: { DefaultPhaseDurations: missing("DefaultPhaseDurations") },
                    },
                    query: {
                        Game: {
                            GameIndex: { getValue: missing("GameIndex") },
                            Game: { getValue: missing("Game") },
                            GameSchedules: { getValue: missing("GameSchedules") },
                            StoredPhaseDurations: { getValue: missing("StoredPhaseDurations") },
                        },
                    },
                },
                raw: {
                    individuality: {
                        getFinalizedBlock: async () => block,
                        getBestBlocks: async () => [block],
                        getChainSpecData: async () => ({
                            name: "Polkadot People",
                            genesisHash: STACK_GENESIS.polkadot.People,
                        }),
                    },
                },
            };
            const result = await readCurrentGame(chain);
            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error).toBeInstanceOf(IndividualityChainEntryError);
            expect((result.error as IndividualityChainEntryError).network).toBe("polkadot");
            expect(result.error.message).toMatch(/^Storage entry Game\.\w+ does not exist/);
        });

        test("a constant read on a network without the pallet fails with the entry and the network", async () => {
            const { readGameAirdropEventIds } = await import("./airdrop-read.js");
            // What polkadot-api 3.2.1 throws reading a constant of a pallet the runtime lacks.
            const missingPallet = async (): Promise<string> => {
                throw new TypeError("Cannot read properties of undefined (reading 'const')");
            };
            const chain = {
                individuality: {
                    constants: { Game: { airdrop_event_id_base: missingPallet } },
                    query: {},
                },
                raw: {
                    individuality: {
                        getChainSpecData: async () => ({
                            name: "Polkadot People",
                            genesisHash: STACK_GENESIS.polkadot.People,
                        }),
                    },
                },
            };
            const result = await readGameAirdropEventIds(chain as never, {
                gameIndex: 1,
                airdropsScheduled: 1,
            });
            expect(result.ok).toBe(false);
            if (result.ok) return;
            expect(result.error).toBeInstanceOf(IndividualityChainEntryError);
            expect([
                (result.error as IndividualityChainEntryError).entry,
                (result.error as IndividualityChainEntryError).network,
            ]).toEqual(["Game.airdrop_event_id_base", "polkadot"]);
        });

        test("a client whose chain spec read fails still reports the entry, without a network", async () => {
            const chain = {
                raw: {
                    individuality: {
                        getChainSpecData: async () => {
                            throw new Error("connection closed");
                        },
                    },
                },
            };
            const error = (await normalizeChainError(
                absent,
                chain,
            )) as IndividualityChainEntryError;
            expect([error.network, error.chainName, error.message]).toEqual([
                null,
                null,
                "Storage entry Game.GameIndex does not exist in the runtime of this People chain, so this call is not available on that network.",
            ]);
        });

        test("an error of this package passes through as it is", async () => {
            const own = new IndividualityDecodeError("Runtime entry Storage(Game.Game) not found");
            expect(await normalizeChainError(own, {})).toBe(own);
            expect(normalizeIndividualityError(own)).toBe(own);
        });

        test("any other error is normalized as before, without querying the chain", async () => {
            let chainQueries = 0;
            const chain = {
                raw: {
                    individuality: {
                        getChainSpecData: async () => {
                            chainQueries += 1;
                            return { name: "x", genesisHash: "0x" };
                        },
                    },
                },
            };
            const error = await normalizeChainError(new Error("node unreachable"), chain);
            expect([error.constructor, error.message, chainQueries]).toEqual([
                ProductIndividualityError,
                "node unreachable",
                0,
            ]);
        });
    });

    describe("error hierarchy", () => {
        test("ProductIndividualityError carries the SdkError marker", () => {
            const err = new ProductIndividualityError("boom");
            expect(err).toBeInstanceOf(Error);
            expect(err.name).toBe("ProductIndividualityError");
            expect(err.isSdkError).toBe(true);
            expect(err.source).toBe("individuality");
        });

        test("IndividualityDecodeError extends the package base", () => {
            const err = new IndividualityDecodeError("unknown recognition variant");
            expect(err).toBeInstanceOf(ProductIndividualityError);
            expect(err).toBeInstanceOf(Error);
            expect(err.name).toBe("IndividualityDecodeError");
            expect(err.isSdkError).toBe(true);
            expect(err.source).toBe("individuality");
        });

        test("carries a cause when given one", () => {
            const cause = new Error("underlying");
            const err = new IndividualityDecodeError("malformed grace ratio", { cause });
            expect(err.cause).toBe(cause);
        });
    });
}
