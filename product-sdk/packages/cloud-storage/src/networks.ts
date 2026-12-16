// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Known Cloud Storage networks.
 *
 * Each environment pairs the genesis hash its signed Trinity stack lists with a
 * per-environment PAPI descriptor. The descriptors build fails when the two
 * disagree.
 */
import { STACK_GENESIS } from "@parity/product-sdk-descriptors/stacks";
import { polkadot_bulletin as polkadotBulletinDescriptor } from "@parity/product-sdk-descriptors/polkadot-bulletin";
import { paseo_bulletin as paseoBulletinDescriptor } from "@parity/product-sdk-descriptors/paseo-bulletin";
import { previewnet_bulletin as previewnetBulletinDescriptor } from "@parity/product-sdk-descriptors/previewnet-bulletin";
import { devnet_bulletin as devnetBulletinDescriptor } from "@parity/product-sdk-descriptors/devnet-bulletin";

export interface CloudStorageNetwork {
    /** Genesis hash of the underlying chain on this environment. */
    genesisHash: `0x${string}`;
    /** PAPI descriptor for typed API access. */
    descriptor: typeof paseoBulletinDescriptor;
}

/**
 * Cloud Storage network presets.
 *
 * Use these with {@link CloudStorageClient.create} when you want to be explicit
 * about the network rather than passing an environment string. Reads go
 * through the host's preimage subscription (container-only); no gateway
 * URL is configured per network.
 */
export const CloudStorageNetworks = {
    polkadot: {
        genesisHash: STACK_GENESIS.polkadot.Bulletin,
        // Polkadot Bulletin has the same TransactionStorage pallet as Paseo but no
        // Sudo; the descriptor type is pinned to the canonical Paseo one so the
        // network interface stays uniform across environments.
        descriptor: polkadotBulletinDescriptor as typeof paseoBulletinDescriptor,
    },
    paseo: {
        genesisHash: STACK_GENESIS.paseo.Bulletin,
        descriptor: paseoBulletinDescriptor,
    },
    previewnet: {
        genesisHash: STACK_GENESIS.previewnet.Bulletin,
        // Previewnet Bulletin runs the same Bulletin runtime as Paseo but is a
        // separate deployment with its own genesis; the descriptor type is
        // pinned to the canonical Paseo one so the network interface stays
        // uniform across environments.
        descriptor: previewnetBulletinDescriptor as typeof paseoBulletinDescriptor,
    },
    devnet: {
        genesisHash: STACK_GENESIS.devnet.Bulletin,
        // Devnet Bulletin (public Paseo testnet) shares the Bulletin runtime
        // shape with Paseo; the descriptor type is pinned to the canonical
        // Paseo one so the network interface stays uniform across environments.
        descriptor: devnetBulletinDescriptor as typeof paseoBulletinDescriptor,
    },
} as const satisfies Record<string, CloudStorageNetwork>;

/** Network keys with built-in presets in {@link CloudStorageNetworks}. */
export type CloudStorageEnvironment = keyof typeof CloudStorageNetworks;

if (import.meta.vitest) {
    const { describe, test, expect } = import.meta.vitest;

    describe("CloudStorageNetworks", () => {
        // CloudStorageClient.create rejects a genesis hash its descriptor
        // does not carry, so a preset that pairs them wrongly cannot be used.
        test("each preset's genesis hash is its descriptor's", () => {
            for (const network of Object.values(CloudStorageNetworks)) {
                expect(network.genesisHash).toBe(network.descriptor.genesis);
            }
        });
    });
}
