// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Errors raised by `@parity/product-sdk-individuality`.
 *
 * `readPersonhoodState` returns a `Result`, so these arrive on the `err`
 * channel rather than as throws. Three kinds reach it:
 *
 * - {@link IndividualityDecodeError}, when the chain returns a shape the
 *   descriptor says is impossible.
 * - {@link IndividualityChainEntryError}, when the chain or its descriptors lack
 *   an entry the call needs, naming the entry and the network.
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
import { STACK_GENESIS } from "@parity/product-sdk-descriptors/stacks";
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
 * An entry a call needs is not usable on the chain it was given: the runtime
 * does not have it, as on a network that does not run the pallet (Polkadot
 * People runs no `Game`, `Score`, `Airdrop`, `PeopleAirdrops` or `ProofOfInk`),
 * or the descriptors do not carry it. The message says which, and names the
 * entry and, when the client reports it, the network.
 */
export class IndividualityChainEntryError extends ProductIndividualityError {
    /** The entry PAPI named, such as `Game.GameIndex`, or `null` when its message did not. */
    readonly entry: string | null;
    /** The chain's network, such as `polkadot`, or `null` when the client does not report it. */
    readonly network: string | null;

    constructor(failure: ChainEntryFailure, network: string | null, options?: ErrorOptions) {
        const subject =
            failure.entry === null
                ? "An entry this call needs"
                : `${failure.kind} entry ${failure.entry}`;
        const chain = network === null ? "this People chain" : `the ${network} People chain`;
        super(
            failure.reason === "absent"
                ? `${subject} does not exist in the runtime of ${chain}, so this call is not available on that network.`
                : `${subject} is absent from the descriptors used for ${chain}, or its shape differs from that chain's runtime. Use that network's own descriptors.`,
            options,
        );
        this.name = "IndividualityChainEntryError";
        this.entry = failure.entry;
        this.network = network;
    }
}

/**
 * `cause` as this package's error: a PAPI error for an entry the chain cannot
 * use becomes an {@link IndividualityChainEntryError}, anything else goes
 * through `normalizeError`.
 */
export function normalizeIndividualityError(
    cause: unknown,
    network: string | null = null,
): ProductIndividualityError {
    const failure = parseChainEntryError(cause);
    return failure
        ? new IndividualityChainEntryError(failure, network, { cause })
        : normalizeError(cause, ProductIndividualityError);
}

/**
 * {@link normalizeIndividualityError}, with an entry error naming the network of
 * `chain`'s People client: the SDK environment whose People genesis it has, or
 * else the name its chain spec reports.
 */
export async function normalizeChainError(
    cause: unknown,
    chain: object,
): Promise<ProductIndividualityError> {
    if (!parseChainEntryError(cause)) return normalizeError(cause, ProductIndividualityError);
    const client = (chain as { raw?: { individuality?: unknown } }).raw?.individuality as
        | { getChainSpecData?: () => Promise<{ name: string; genesisHash: string }> }
        | undefined;
    let network: string | null = null;
    try {
        const spec = await client?.getChainSpecData?.();
        if (spec) {
            const genesis = spec.genesisHash.toLowerCase();
            network =
                (Object.keys(STACK_GENESIS) as (keyof typeof STACK_GENESIS)[]).find(
                    (environment) => STACK_GENESIS[environment].People === genesis,
                ) ?? spec.name;
        }
    } catch {
        // The network only adds to the message; the entry error is reported either way.
    }
    return normalizeIndividualityError(cause, network);
}

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    describe("normalizeChainError", () => {
        const absent = new Error("Runtime entry Storage(Game.GameIndex) not found");
        const peopleOf = (genesisHash: string, name = "Polkadot People") => ({
            raw: { individuality: { getChainSpecData: async () => ({ name, genesisHash }) } },
        });

        test("an entry the runtime lacks names the entry and the SDK environment", async () => {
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

        test("a chain no environment matches is named by its chain spec", async () => {
            const error = await normalizeChainError(
                absent,
                peopleOf(`0x${"00".repeat(32)}`, "Kitchensink"),
            );
            expect((error as IndividualityChainEntryError).network).toBe("Kitchensink");
        });

        test("a descriptor that lacks the entry says so, not that the runtime does", async () => {
            const error = await normalizeChainError(
                new Error("Incompatible runtime entry Tx(Game.report)"),
                {},
            );
            expect(error.message).toContain("Tx entry Game.report is absent from the descriptors");
            expect((error as IndividualityChainEntryError).network).toBeNull();
        });

        test("a read on a network without the pallet fails naming the entry and the network", async () => {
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

        test("any other error is normalized as before, without asking the chain", async () => {
            let asked = false;
            const chain = {
                raw: {
                    individuality: {
                        getChainSpecData: async () => {
                            asked = true;
                            return { name: "x", genesisHash: "0x" };
                        },
                    },
                },
            };
            const error = await normalizeChainError(new Error("node unreachable"), chain);
            expect([error.constructor, error.message, asked]).toEqual([
                ProductIndividualityError,
                "node unreachable",
                false,
            ]);
        });
    });

    // Asserted structurally rather than through `isSdkError` from
    // `@parity/product-sdk-errors`: importing it would make this package's fast
    // test loop depend on that package being built first. `isSdkError` is
    // `e instanceof Error && e.isSdkError === true`, and its own suite covers
    // the predicate — so the two assertions below are the whole contract.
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
