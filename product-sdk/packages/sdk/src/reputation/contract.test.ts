// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { getChainAPI } from "@parity/product-sdk-chain-client";
import type {
    HonourChain,
    HonourReadsChain,
    HonourTalliesChain,
} from "@parity/product-sdk-reputation";
import { expect, test } from "vitest";
import type { WithoutPallets } from "../contract-harness.js";
import {
    createAttestationClient,
    honourSubjectId,
    MAX_HONOUR_TALLY_READ_IDS,
    ReputationUnavailableError,
    readHonour,
    readHonourCounts,
    readHonourTallies,
    readHonourTally,
} from "./index.js";

type Assert<T extends true> = T;
type PaseoClient = Awaited<ReturnType<typeof getChainAPI<"paseo">>>;
type PreviewnetClient = Awaited<ReturnType<typeof getChainAPI<"previewnet">>>;
type PaseoHonour = Assert<PaseoClient extends HonourChain ? true : false>;
type PreviewnetHonour = Assert<PreviewnetClient extends HonourChain ? true : false>;
type PaseoHonourTallies = Assert<PaseoClient extends HonourTalliesChain ? true : false>;
type PreviewnetHonourTallies = Assert<PreviewnetClient extends HonourTalliesChain ? true : false>;
type PaseoHonourReads = Assert<PaseoClient extends HonourReadsChain ? true : false>;
type PreviewnetHonourReads = Assert<PreviewnetClient extends HonourReadsChain ? true : false>;
// The raw client reads Honour untyped, so a client still fits once its
// descriptors lose `Honour.Tally`, as a refresh after a runtime that counts
// votes will make them.
type ClientWithoutTypedHonour = WithoutPallets<PaseoClient, "individuality", "Honour">;
type FitsWithoutTypedHonour = Assert<ClientWithoutTypedHonour extends HonourChain ? true : false>;
type TalliesFitWithoutTypedHonour = Assert<
    ClientWithoutTypedHonour extends HonourTalliesChain ? true : false
>;
// The negative control: without typed Honour, a client whose raw client
// cannot read untyped does not fit.
type BareClient = Omit<ClientWithoutTypedHonour, "raw"> & {
    raw: { individuality: Pick<PaseoClient["raw"]["individuality"], "getFinalizedBlock"> };
};
type RejectBareClient = Assert<BareClient extends HonourChain ? false : true>;
type RejectBareTallies = Assert<BareClient extends HonourTalliesChain ? false : true>;
type RejectBareReads = Assert<BareClient extends HonourReadsChain ? false : true>;

test("the reputation subpath exports the client and read functions", () => {
    expect(createAttestationClient).toBeTypeOf("function");
    expect(readHonourTally).toBeTypeOf("function");
    expect(readHonourTallies).toBeTypeOf("function");
    expect(readHonour).toBeTypeOf("function");
    expect(readHonourCounts).toBeTypeOf("function");
    expect(honourSubjectId).toBeTypeOf("function");
    expect(new ReputationUnavailableError("x").name).toBe("ReputationUnavailableError");
    expect(MAX_HONOUR_TALLY_READ_IDS).toBe(1000);
});
