// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The chain client a test hands `conversionNetwork`: one connected to the Asset Hub with
// `genesisHash`, whose People's universal location starts with Polkadot unless the test passes
// another People. Vitest skips this file, since it is not a test file, and the build never imports
// it.
import type { NetworkId } from "./asset.js";
import type { ChainSpecSource, PeopleNetworkReads } from "./stack.js";

/** A People parachain whose universal location starts with `network`. */
export const peopleUnder = (
    network: NetworkId = { type: "Polkadot", value: undefined },
): PeopleNetworkReads => ({
    constants: {
        PolkadotXcm: {
            UniversalLocation: async () => ({
                type: "X2",
                value: [
                    { type: "GlobalConsensus", value: network },
                    { type: "Parachain", value: 1502 },
                ],
            }),
        },
    },
});

export const connectedTo = (
    genesisHash: string,
    individuality: PeopleNetworkReads = peopleUnder(),
): { raw: { assetHub: ChainSpecSource }; individuality: PeopleNetworkReads } => ({
    raw: { assetHub: { getChainSpecData: async () => ({ genesisHash }) } },
    individuality,
});
