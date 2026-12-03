// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Test harness for metadata: runtimes with chosen transaction-extension
 * pipelines, built from a frozen People runtime, so a test does not depend on
 * the pipelines a live network declares.
 *
 * Imported only from in-source test blocks, so no bundled entry contains it.
 */
import { readFileSync } from "node:fs";
import { metadata } from "@polkadot-api/substrate-bindings";

/** The frozen People runtime people-paseo 2004003, kept by the individuality package. */
const FROZEN_PEOPLE = new Uint8Array(
    readFileSync(
        new URL("../../individuality/fixtures/people-paseo-2004003.scale", import.meta.url),
    ),
);

/** The extensions a plain account transaction carries, in the order the runtime encodes them. */
export const PLAIN_EXTENSIONS = [
    "AuthorizeCall",
    "CheckNonZeroSender",
    "CheckSpecVersion",
    "CheckTxVersion",
    "CheckGenesis",
    "CheckMortality",
    "CheckNonce",
    "CheckWeight",
    "ChargeAssetTxPayment",
    "CheckMetadataHash",
    "StorageWeightReclaim",
] as const;

function decodeFrozen() {
    const decoded = metadata.dec(FROZEN_PEOPLE);
    if (decoded.metadata.tag !== "v16") throw new Error("expected v16 metadata");
    return { decoded, extrinsic: decoded.metadata.value.extrinsic };
}

/** Every extension the frozen runtime declares, in its encoding order. */
export const FROZEN_EXTENSIONS: string[] = (() => {
    const { extrinsic } = decodeFrozen();
    return extrinsic.signedExtensionsByVersion[0]![1].map(
        (index) => extrinsic.signedExtensions[index]!.identifier,
    );
})();

/**
 * The frozen runtime with its pipelines replaced: version `v` declares
 * `pipelines[v]`, in that order. Throws for an extension it does not have.
 */
export function runtimeWithPipelines(pipelines: Record<number, readonly string[]>): Uint8Array {
    const { decoded, extrinsic } = decodeFrozen();
    const indexOf = (identifier: string) => {
        const index = extrinsic.signedExtensions.findIndex(
            (entry) => entry.identifier === identifier,
        );
        if (index === -1) throw new Error(`the frozen runtime has no ${identifier} extension`);
        return index;
    };
    extrinsic.signedExtensionsByVersion = Object.entries(pipelines).map(
        ([version, identifiers]) => [Number(version), identifiers.map(indexOf)],
    );
    return metadata.enc(decoded);
}
