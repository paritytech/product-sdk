// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `withAsPerson`: run a call under a person origin instead of an account origin.
 *
 * This wraps a signer rather than the submitter, and that is the whole design.
 * The `AsPerson` value cannot be chosen at the call site, because it depends on
 * the nonce and, for the proof variants, on a hash over every other extension in
 * the pipeline. PAPI 3 hands every transaction to its `TxCreator` as one
 * payload, and the wrapper fills nonce, mortality, tip, genesis and the runtime
 * versions there before it patches. That is the one place where those values
 * exist and are still patchable, so it is where this belongs.
 *
 * The consequence worth knowing: nothing in `@parity/product-sdk-tx` changes.
 * A decorated signer composes with `submitAndWatch`, `batchSubmitAndWatch`, fee
 * estimation and plain `createSubmitAndWatch` for free.
 *
 * ```ts
 * import { submitAndWatch } from "@parity/product-sdk-tx";
 * import { withAsPerson } from "@parity/product-sdk-individuality";
 *
 * const signer = withAsPerson(accounts.getProductAccountSigner(account), {
 *     tag: "AliasWithAccount",
 * });
 * await submitAndWatch(
 *     api.tx.Game.sign_up_with_alias({ identifier_key, statement_account, sig }),
 *     signer,
 * );
 * ```
 *
 * The origin works, the call does not: `sig`, the statement-account proof, is a
 * bare `blake2_256` hash and the host's `signRaw` always `<Bytes>`-wraps it.
 *
 * The order inside the creator is `withOriginExtension`'s, in
 * `origin-extension.ts`. Getting it wrong produces a bad proof with nothing
 * local to read, which is why it lives in one place.
 */
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";

import {
    AS_PERSON,
    type AsPersonValue,
    type ExtensionPipeline,
    encodeAsPersonInfo,
    encodeChecked,
    readExtensionPipeline,
} from "./as-person-codec.js";
import {
    type PapiSignedExtensions,
    buildImplication,
    implicationMessage,
    reviseMessage,
} from "./as-person-implication.js";
import { AsPersonError } from "./errors.js";
import {
    CHECK_NONCE,
    RESTRICT_ORIGINS,
    VERIFY_SIGNATURE,
    cachedPipelineReader,
    nonceFrom,
    requestProof,
    type CreateRingVRFProof,
    type RingVRFProof,
    withOriginExtension,
    withSlot,
} from "./origin-extension.js";

// Re-exported from the shared plumbing, so the types stay importable from where
// consumers found them before `withLiteAlias` moved them to `origin-extension.ts`.
export type { CreateRingVRFProof, RingVRFProof } from "./origin-extension.js";

/**
 * Which person origin the transaction should run under.
 *
 * Only the alias variants are here. `AsPersonalIdentityWithProof` needs a raw
 * sr25519 signature over the implication hash, which no host call currently
 * produces, and `AsPersonalIdentityWithAccount` has no known consumer.
 */
export type AsPersonInfo =
    /**
     * Signed by an account already bound to the alias, via
     * `People.set_alias_account`. Needs no proof.
     *
     * The chain reads `People.AccountToAlias` for the signing account and
     * requires the stored ring revision to be current. When it is not, the chain
     * answers `BadSigner` and {@link AsPersonInfo} `AliasWithAccountRevised` is
     * the variant that fixes it. That cannot be detected from here without
     * reading the ring root.
     */
    | { tag: "AliasWithAccount" }
    /**
     * No signature: a general transaction with a `None` origin, authorized by the
     * proof alone.
     *
     * The chain accepts this for `People.set_alias_account` and nothing else, and
     * requires the proof's context to be one the runtime allows accounts to be
     * bound in. Individuality up to v0.11.2 fixes those as constants that no
     * host-minted context can equal, so a runtime on those versions rejects the
     * call however correct the bytes are. From v0.12.0 the runtime derives them
     * with the same product-scoped construction the host uses. Nothing here
     * depends on which of the two a chain runs.
     */
    | { tag: "AliasWithProof"; createProof: CreateRingVRFProof }
    /**
     * Signed, and moves the stored alias to the ring revision in force now.
     *
     * The proof must be over the same context the alias was originally bound in.
     */
    | { tag: "AliasWithAccountRevised"; createProof: CreateRingVRFProof };

/**
 * Build the `AsPerson` value for `info`, requesting a proof when the variant
 * needs one.
 *
 * Called after every other slot holds its final value, because two of the three
 * variants hash them.
 */
async function buildValue(
    pipeline: ExtensionPipeline,
    callData: Uint8Array,
    extensions: PapiSignedExtensions,
    info: AsPersonInfo,
    aliasAccount: Uint8Array,
): Promise<AsPersonValue> {
    switch (info.tag) {
        case "AliasWithAccount":
            return {
                tag: "AsPersonalAliasWithAccount",
                nonce: nonceFrom(pipeline, extensions),
            };

        case "AliasWithProof": {
            const proof = await requestProof(
                info.createProof,
                implicationMessage(pipeline, callData, extensions, AS_PERSON),
            );
            return {
                tag: "AsPersonalAliasWithProof",
                proof: proof.proof,
                ringIndex: proof.ringIndex,
                revision: proof.ringRevision,
                context: proof.contextualAlias.context,
            };
        }

        case "AliasWithAccountRevised": {
            const nonce = nonceFrom(pipeline, extensions);
            // This variant binds the implication plus a label, the alias account
            // and the nonce, so it needs the implication bytes rather than the
            // plain message.
            const implication = buildImplication(pipeline, callData, extensions, AS_PERSON);
            const proof = await requestProof(
                info.createProof,
                reviseMessage(implication, aliasAccount, nonce),
            );
            return {
                tag: "AsPersonalAliasWithAccountRevised",
                nonce,
                proof: proof.proof,
                ringIndex: proof.ringIndex,
                revision: proof.ringRevision,
                context: proof.contextualAlias.context,
            };
        }

        default:
            // Unreachable through the typed union, reachable from JavaScript. The
            // switch returning `undefined` would encode the extension as `None`,
            // which runs the call under a plain account origin: a transaction that
            // can succeed while doing the wrong thing.
            throw new AsPersonError("unknown AsPerson variant");
    }
}

/**
 * Wrap a signer so its transactions run under a person origin.
 *
 * `signBytes` and `publicKey` pass through untouched. PAPI stamps `publicKey`
 * into the extrinsic and uses it to fetch the nonce, so it has to stay the inner
 * signer's.
 *
 * @param signer - the signer to wrap, e.g. from
 *   `AccountsProvider.getProductAccountSigner`.
 * @param info - which person origin to use, and where the proof comes from.
 * @returns a transaction creator usable anywhere the original was.
 */
export function withAsPerson(
    signer: CommonSignerTxCreator,
    info: AsPersonInfo,
): CommonSignerTxCreator {
    return withOriginExtension<AsPersonValue>(signer, {
        identifier: AS_PERSON,
        unsigned: info.tag === "AliasWithProof",
        encode: encodeAsPersonInfo,
        buildValue: (pipeline, callData, extensions, aliasAccount) =>
            buildValue(pipeline, callData, extensions, info, aliasAccount),
    });
}

if (import.meta.vitest) {
    const { describe, expect, test, vi } = import.meta.vitest;
    const { signTx, spyCreator } = await import("./creator-harness.js");
    const { OLDER_PEOPLE_RUNTIME, peopleRuntimesDeclaring, copyPipeline } = await import(
        "./metadata-harness.js"
    );

    /**
     * Local hex formatter, deliberately not the one the code under test uses.
     * Sharing a formatter with the implementation would hide a bug in it, and it
     * keeps this package's fast test loop off a sibling workspace package.
     */
    const hex = (bytes: Uint8Array) =>
        `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

    const PUBLIC_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const CALL_DATA = Uint8Array.from([0x33, 0x01, 0xaa]);
    const PROOF_BYTES = Uint8Array.from([0xaa, 0xbb, 0xcc]);
    const CONTEXT = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);

    const RING_PROOF: RingVRFProof = {
        proof: PROOF_BYTES,
        contextualAlias: { context: CONTEXT, alias: new Uint8Array(32) },
        ringIndex: 4,
        ringRevision: 5,
    };

    /**
     * The map PAPI hands to `signTx`: every declared slot except
     * `VerifyMultiSignature`, which PAPI drops whenever the host is to sign.
     * Values are positional so a wrong slot is readable in a failure.
     */
    function papiExtensions(pipeline: ExtensionPipeline, nonce = 7): PapiSignedExtensions {
        const nonceBytes = pipeline.codec(pipeline.slot(CHECK_NONCE).type)[0](nonce);
        return Object.fromEntries(
            pipeline.extensions
                .filter((slot) => slot.identifier !== VERIFY_SIGNATURE)
                .map((slot, index) => [
                    slot.identifier,
                    {
                        identifier: slot.identifier,
                        value:
                            slot.identifier === CHECK_NONCE ? nonceBytes : Uint8Array.from([index]),
                        additionalSigned: Uint8Array.from([100 + index]),
                    },
                ]),
        ) as PapiSignedExtensions;
    }

    /** An inner signer that records exactly what it was handed. */
    function spySigner() {
        return spyCreator(
            PUBLIC_KEY,
            vi.fn(async () => Uint8Array.from([0xff])),
        );
    }

    describe.each(peopleRuntimesDeclaring(AS_PERSON))(
        "withAsPerson on $network",
        ({ metadata }) => {
            const METADATA = metadata;
            const PIPELINE = readExtensionPipeline(metadata);
            const extensionsFor = (nonce = 7) => papiExtensions(PIPELINE, nonce);
            /** `identifier`'s value in `extensions`, read back with the chain's own codec. */
            const decodeSlot = (extensions: PapiSignedExtensions, identifier: string) =>
                PIPELINE.codec(PIPELINE.slot(identifier).type)[1](extensions[identifier].value);

            /** `extensions` with RestrictOrigins set to true, when the chain declares it. */
            const withRestrictOrigins = (extensions: PapiSignedExtensions) =>
                PIPELINE.extensions.some((slot) => slot.identifier === RESTRICT_ORIGINS)
                    ? withSlot(PIPELINE, extensions, RESTRICT_ORIGINS, Uint8Array.from([0x01]))
                    : extensions;

            const sign = async (info: AsPersonInfo, extensions = extensionsFor()) => {
                const { signer, calls } = spySigner();
                const result = await signTx(
                    withAsPerson(signer, info),
                    CALL_DATA,
                    extensions,
                    METADATA,
                );
                return { result, calls, seen: calls[0].extensions };
            };

            describe("shared behaviour", () => {
                test("sets RestrictOrigins to true", () => {
                    // False is an immediate InvalidTransaction::Call for a person origin,
                    // and PAPI's default is false.
                    return sign({ tag: "AliasWithAccount" }).then(({ seen }) => {
                        const declared = PIPELINE.extensions.some(
                            (slot) => slot.identifier === RESTRICT_ORIGINS,
                        );
                        expect(seen[RESTRICT_ORIGINS]?.value).toEqual(
                            declared
                                ? PIPELINE.codec(PIPELINE.slot(RESTRICT_ORIGINS).type)[0](true)
                                : undefined,
                        );
                    });
                });

                test("patches RestrictOrigins before hashing, so it is inside the proof", async () => {
                    // The ordering claim, asserted rather than asserted-in-a-comment: the
                    // message the proof covers must be the one computed over
                    // RestrictOrigins = true.
                    let seenMessage: Uint8Array | undefined;
                    await sign({
                        tag: "AliasWithProof",
                        createProof: async (message) => {
                            seenMessage = message;
                            return RING_PROOF;
                        },
                    });

                    const patched = withSlot(
                        PIPELINE,
                        withRestrictOrigins(extensionsFor()),
                        VERIFY_SIGNATURE,
                        Uint8Array.from([0x00]),
                    );
                    expect(seenMessage).toEqual(
                        implicationMessage(PIPELINE, CALL_DATA, patched, AS_PERSON),
                    );
                });

                test("writes AsPerson last, and its value is outside its own hash", async () => {
                    let seenMessage: Uint8Array | undefined;
                    const { seen } = await sign({
                        tag: "AliasWithProof",
                        createProof: async (message) => {
                            seenMessage = message;
                            return RING_PROOF;
                        },
                    });

                    // AsPerson ends up holding the proof.
                    expect(decodeSlot(seen, AS_PERSON).type).toBe("AsPersonalAliasWithProof");

                    // And re-hashing the *final* map, proof and all, reproduces the very
                    // message the proof was taken over. That equality is the property the
                    // whole ordering rests on: writing the proof into AsPerson cannot
                    // invalidate the proof, because AsPerson is outside its own hash. If
                    // this ever became an inequality the design would be circular.
                    expect(seenMessage).toEqual(
                        implicationMessage(PIPELINE, CALL_DATA, seen, AS_PERSON),
                    );
                });

                test("keeps the map in the order the chain declares", async () => {
                    const { seen } = await sign({ tag: "AliasWithAccount" });
                    const declared = PIPELINE.extensions
                        .map((slot) => slot.identifier)
                        .filter((identifier) => identifier in seen);
                    expect(Object.keys(seen)).toEqual(declared);
                });

                test("passes the call data through and names the pipeline version", async () => {
                    const { signer, calls } = spySigner();
                    await signTx(
                        withAsPerson(signer, { tag: "AliasWithAccount" }),
                        CALL_DATA,
                        extensionsFor(),
                        METADATA,
                    );
                    expect(calls[0].callData).toEqual(CALL_DATA);
                    expect(calls[0].txExtVersion).toBe(PIPELINE.version);
                });

                test("returns whatever the inner signer returned", async () => {
                    const { result } = await sign({ tag: "AliasWithAccount" });
                    expect(result).toBe("0xdead");
                });
            });

            describe("input validation at the package boundary", () => {
                test("an unrecognized tag throws instead of silently encoding None", async () => {
                    // None would run the call under a plain account origin, so it could
                    // succeed while doing the wrong thing. Reachable from JavaScript,
                    // including by passing the on-chain variant name by mistake.
                    for (const tag of [
                        "aliasWithAccount",
                        "AsPersonalAliasWithAccount",
                        "Typo",
                        undefined,
                    ]) {
                        await expect(sign({ tag } as unknown as AsPersonInfo)).rejects.toThrow(
                            AsPersonError,
                        );
                    }
                });
            });

            describe("AliasWithAccount", () => {
                test("encodes variant 0 with the nonce PAPI already put in CheckNonce", async () => {
                    const { seen } = await sign({ tag: "AliasWithAccount" }, extensionsFor(7));
                    // Taking the nonce from the slot PAPI filled is what makes the two
                    // impossible to disagree.
                    expect(decodeSlot(seen, AS_PERSON)).toEqual({
                        type: "AsPersonalAliasWithAccount",
                        value: 7,
                    });
                });

                test("tracks the nonce rather than assuming one", async () => {
                    const { seen } = await sign({ tag: "AliasWithAccount" }, extensionsFor(300));
                    expect(decodeSlot(seen, AS_PERSON).value).toBe(300);
                });

                test("leaves VerifyMultiSignature absent so the host signs", async () => {
                    // Origin has to be Signed for this variant. The host owns the slot
                    // whenever it is not supplied.
                    const { seen } = await sign({ tag: "AliasWithAccount" });
                    expect(VERIFY_SIGNATURE in seen).toBe(false);
                });

                test("fills the nonce before building the value when the payload has none", async () => {
                    // The PAPI 3 nonce enhancer runs inside the wrapper, so the value is
                    // built from the nonce it filled, here the one the caller passed.
                    const extensions = Object.fromEntries(
                        Object.entries(extensionsFor()).filter(([key]) => key !== CHECK_NONCE),
                    ) as PapiSignedExtensions;
                    const { signer, calls } = spySigner();
                    await signTx(
                        withAsPerson(signer, { tag: "AliasWithAccount" }),
                        CALL_DATA,
                        extensions,
                        METADATA,
                        { nonce: 9 },
                    );
                    expect(decodeSlot(calls[0].extensions, AS_PERSON).value).toBe(9);
                });
            });

            describe("AliasWithProof", () => {
                const info = (
                    createProof: CreateRingVRFProof = async () => RING_PROOF,
                ): AsPersonInfo => ({
                    tag: "AliasWithProof",
                    createProof,
                });

                test("sets VerifyMultiSignature to Disabled so the origin is None", async () => {
                    // The host returns an unsigned general transaction only when the
                    // caller supplies this slot.
                    const { seen } = await sign(info());
                    expect(decodeSlot(seen, VERIFY_SIGNATURE)).toEqual({ type: "Disabled" });
                    expect(hex(seen[VERIFY_SIGNATURE].additionalSigned)).toBe("0x");
                });

                test("encodes the proof variant from the returned proof, including the revision", async () => {
                    const { seen } = await sign(info());
                    expect(decodeSlot(seen, AS_PERSON)).toEqual({
                        type: "AsPersonalAliasWithProof",
                        value: [PROOF_BYTES, 4, 5, hex(CONTEXT)],
                    });
                });

                test("takes the context from the proof, not from the request", async () => {
                    // Whichever call mints the proof decides the context, which is what
                    // lets a future host call slot in with no change here.
                    const other = Uint8Array.from({ length: 32 }, () => 0x99);
                    const { seen } = await sign(
                        info(async () => ({
                            ...RING_PROOF,
                            contextualAlias: { context: other, alias: new Uint8Array(32) },
                        })),
                    );
                    expect(decodeSlot(seen, AS_PERSON).value[3]).toBe(hex(other));
                });

                test("calls createProof exactly once, with a 32-byte message", async () => {
                    const createProof = vi.fn<CreateRingVRFProof>(async () => RING_PROOF);
                    await sign(info(createProof));
                    expect(createProof).toHaveBeenCalledOnce();
                    expect(createProof.mock.calls[0][0]).toHaveLength(32);
                });

                test("reports a proof that resolves with the wrong shape as this package's error", async () => {
                    // The likelier mistake than a rejection: callers adapt a host call
                    // that returns a Result into a promise of a plain object.
                    const malformed = [
                        async () => undefined,
                        async () => ({}),
                        async () => ({ proof: PROOF_BYTES, ringIndex: 1, ringRevision: 1 }),
                        async () => ({ ...RING_PROOF, ringIndex: "4" }),
                    ] as unknown as CreateRingVRFProof[];

                    for (const createProof of malformed) {
                        await expect(sign(info(createProof))).rejects.toThrow(AsPersonError);
                    }
                });

                test("does not sign when the proof shape is wrong", async () => {
                    const { signer, calls } = spySigner();
                    await signTx(
                        withAsPerson(signer, {
                            tag: "AliasWithProof",
                            createProof: (async () => undefined) as unknown as CreateRingVRFProof,
                        }),
                        CALL_DATA,
                        extensionsFor(),
                        METADATA,
                    ).catch(() => {});
                    expect(calls).toHaveLength(0);
                });

                test("rejects an empty proof", async () => {
                    await expect(
                        sign(info(async () => ({ ...RING_PROOF, proof: new Uint8Array() }))),
                    ).rejects.toThrow(AsPersonError);
                });

                test("rejects a proof larger than the chain accepts", async () => {
                    // PAPI's byte encoder enforces no BoundedVec bound, so without this
                    // the SDK builds an extrinsic the node rejects on decode.
                    await expect(
                        sign(info(async () => ({ ...RING_PROOF, proof: new Uint8Array(100_000) }))),
                    ).rejects.toThrow(AsPersonError);
                });

                test("reports a rejected proof as this package's error", async () => {
                    const boom = new Error("user declined");
                    await expect(
                        sign(
                            info(async () => {
                                throw boom;
                            }),
                        ),
                    ).rejects.toThrow(AsPersonError);
                });

                test("keeps the underlying rejection as the cause", async () => {
                    const boom = new Error("host unavailable");
                    await sign(
                        info(async () => {
                            throw boom;
                        }),
                    ).then(
                        () => expect.unreachable("should have thrown"),
                        (error) => expect((error as Error).cause).toBe(boom),
                    );
                });

                test("does not sign when the proof fails", async () => {
                    const { signer, calls } = spySigner();
                    await signTx(
                        withAsPerson(signer, {
                            tag: "AliasWithProof",
                            createProof: async () => {
                                throw new Error("nope");
                            },
                        }),
                        CALL_DATA,
                        extensionsFor(),
                        METADATA,
                    ).catch(() => {});
                    expect(calls).toHaveLength(0);
                });

                test("rejects a proof whose context is not 32 bytes", async () => {
                    // Caught by the codec's round-trip guard rather than by a length
                    // check here, so the metadata stays the authority on the width.
                    await expect(
                        sign(
                            info(async () => ({
                                ...RING_PROOF,
                                contextualAlias: {
                                    context: CONTEXT.slice(0, 31),
                                    alias: new Uint8Array(32),
                                },
                            })),
                        ),
                    ).rejects.toThrow(AsPersonError);
                });
            });

            describe("AliasWithAccountRevised", () => {
                const info = (
                    createProof: CreateRingVRFProof = async () => RING_PROOF,
                ): AsPersonInfo => ({
                    tag: "AliasWithAccountRevised",
                    createProof,
                });

                test("encodes the revised variant with the nonce first", async () => {
                    const { seen } = await sign(info(), extensionsFor(9));
                    expect(decodeSlot(seen, AS_PERSON)).toEqual({
                        type: "AsPersonalAliasWithAccountRevised",
                        value: [9, PROOF_BYTES, 4, 5, hex(CONTEXT)],
                    });
                });

                test("binds the revise message, not the plain implication hash", async () => {
                    let seenMessage: Uint8Array | undefined;
                    await sign(
                        info(async (message) => {
                            seenMessage = message;
                            return RING_PROOF;
                        }),
                        extensionsFor(9),
                    );

                    const patched = withRestrictOrigins(extensionsFor(9));
                    const implication = buildImplication(PIPELINE, CALL_DATA, patched, AS_PERSON);
                    expect(seenMessage).toEqual(reviseMessage(implication, PUBLIC_KEY, 9));
                    // The distinction that matters: it is not the plain message.
                    expect(seenMessage).not.toEqual(
                        implicationMessage(PIPELINE, CALL_DATA, patched, AS_PERSON),
                    );
                });

                test("uses the signer's own public key as the alias account", async () => {
                    let seenMessage: Uint8Array | undefined;
                    await sign(
                        info(async (message) => {
                            seenMessage = message;
                            return RING_PROOF;
                        }),
                        extensionsFor(9),
                    );
                    const patched = withRestrictOrigins(extensionsFor(9));
                    const wrongAccount = Uint8Array.from({ length: 32 }, () => 0x07);
                    expect(seenMessage).not.toEqual(
                        reviseMessage(
                            buildImplication(PIPELINE, CALL_DATA, patched, AS_PERSON),
                            wrongAccount,
                            9,
                        ),
                    );
                });

                test("leaves VerifyMultiSignature absent, because the origin must be signed", async () => {
                    const { seen } = await sign(info());
                    expect(VERIFY_SIGNATURE in seen).toBe(false);
                });
            });
        },
    );

    describe("withAsPerson", () => {
        const METADATA = OLDER_PEOPLE_RUNTIME;
        const PIPELINE = readExtensionPipeline(METADATA);

        test("passes publicKey and signBytes straight through", async () => {
            const { signer } = spySigner();
            const wrapped = withAsPerson(signer, { tag: "AliasWithAccount" });
            expect(wrapped.publicKey).toBe(signer.publicKey);
            expect(hex(await wrapped.signBytes(Uint8Array.from([1])))).toBe("0xff");
            expect(signer.signBytes).toHaveBeenCalledOnce();
        });

        test("reads the metadata once per signer, not once per signature", async () => {
            // Decoding the blob is about 7 ms. PAPI hands the same metadata until
            // the runtime upgrades, so the pipeline is cached on it.
            const { signer } = spySigner();
            const wrapped = withAsPerson(signer, { tag: "AliasWithAccount" });

            const first = process.hrtime.bigint();
            await signTx(wrapped, CALL_DATA, papiExtensions(PIPELINE), METADATA);
            const firstMs = Number(process.hrtime.bigint() - first) / 1e6;

            const second = process.hrtime.bigint();
            await signTx(wrapped, CALL_DATA, papiExtensions(PIPELINE), METADATA);
            const secondMs = Number(process.hrtime.bigint() - second) / 1e6;

            // Generous ratio so this is not a flaky timing test: the point is that
            // the decode is gone, not how fast the rest is.
            expect(secondMs).toBeLessThan(firstMs / 2);
        });

        test("re-reads the metadata when the runtime changes", async () => {
            // Different metadata means a different runtime, so the cache must miss
            // and the second transaction is built against the other runtime's
            // highest pipeline, here a copy of version 0 declared as version 3.
            const { signer, calls } = spySigner();
            const wrapped = withAsPerson(signer, { tag: "AliasWithAccount" });
            const other = copyPipeline(METADATA, 3);
            await signTx(wrapped, CALL_DATA, papiExtensions(PIPELINE), METADATA);
            await signTx(wrapped, CALL_DATA, papiExtensions(PIPELINE), other);
            expect(calls.map((call) => call.txExtVersion)).toEqual([0, 3]);
        });
    });
}
