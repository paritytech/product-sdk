// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { getChainAPI } from "@parity/product-sdk-chain-client";
import type { HonourChain, HonourTalliesChain } from "@parity/product-sdk-reputation";
import type { PolkadotClient } from "polkadot-api";
import { expect, test } from "vitest";
import type { WithoutPallets } from "../contract-harness.js";
import {
    createAttestationClient,
    honourSubjectId,
    MAX_HONOUR_TALLY_READ_IDS,
    ReputationUnavailableError,
    readHonour,
    readHonourTallies,
    readHonourTally,
} from "./index.js";

type Assert<T extends true> = T;
type PaseoClient = Awaited<ReturnType<typeof getChainAPI<"paseo">>>;
type PreviewnetClient = Awaited<ReturnType<typeof getChainAPI<"previewnet">>>;
type PaseoHonour = Assert<PaseoClient extends HonourChain ? true : false>;
type PreviewnetHonour = Assert<PreviewnetClient extends HonourChain ? true : false>;
type TalliesChainIsHonourChain = Assert<HonourTalliesChain extends HonourChain ? true : false>;
// The raw client reads Honour untyped, so a client still fits once its
// descriptors lose `Honour.Tally`, as a refresh after a runtime that counts
// votes will make them.
type ClientWithoutTypedHonour = WithoutPallets<PaseoClient, "individuality", "Honour">;
type FitsWithoutTypedHonour = Assert<ClientWithoutTypedHonour extends HonourChain ? true : false>;
// An app that builds the object itself, with its own polkadot-api client.
type HandBuiltChain = { individuality: unknown; raw: { individuality: PolkadotClient } };
type FitsHandBuilt = Assert<HandBuiltChain extends HonourChain ? true : false>;
// The negative controls: a raw client that cannot read untyped does not fit,
// and neither does the typed-only shape 0.3.0 took.
type BareClient = Omit<ClientWithoutTypedHonour, "raw"> & {
    raw: { individuality: Pick<PaseoClient["raw"]["individuality"], "getFinalizedBlock"> };
};
type RejectBareClient = Assert<BareClient extends HonourChain ? false : true>;
type TypedOnlyChain = {
    individuality: PaseoClient["individuality"];
    raw: { individuality: Pick<PolkadotClient, "getFinalizedBlock"> };
};
type RejectTypedOnly = Assert<TypedOnlyChain extends HonourChain ? false : true>;

test("the reputation subpath exports the client and read functions", () => {
    expect(createAttestationClient).toBeTypeOf("function");
    expect(readHonour).toBeTypeOf("function");
    expect(readHonourTally).toBeTypeOf("function");
    expect(readHonourTallies).toBeTypeOf("function");
    expect(honourSubjectId).toBeTypeOf("function");
    expect(new ReputationUnavailableError("x").name).toBe("ReputationUnavailableError");
    expect(MAX_HONOUR_TALLY_READ_IDS).toBe(1000);
});
