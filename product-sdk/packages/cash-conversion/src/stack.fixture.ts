// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The chain client a test hands `conversionNetwork`: one connected to the Asset Hub with
// `genesisHash`. Vitest skips this file, since it is not a test file, and the build never imports
// it.
import type { ChainSpecSource } from "./stack.js";

export const connectedTo = (genesisHash: string): { raw: { assetHub: ChainSpecSource } } => ({
    raw: { assetHub: { getChainSpecData: async () => ({ genesisHash }) } },
});
