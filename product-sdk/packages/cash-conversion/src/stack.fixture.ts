// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The People a test hands `conversionNetwork`: a parachain whose universal location starts with
// `network`, Polkadot unless told otherwise. Vitest skips this file, since it is not a test file,
// and the build never imports it.
import type { NetworkId } from "./asset.js";
import type { PeopleNetworkReads } from "./stack.js";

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
