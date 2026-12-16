// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { ENVIRONMENTS, STACK_GENESIS } from "./generated/values.js";

export * from "./generated/values.js";

/** The environment whose stack lists `genesisHash` for `role`, in any letter case. */
export function environmentOfGenesis(role, genesisHash) {
    const hash = genesisHash.toLowerCase();
    return ENVIRONMENTS.find((environment) => STACK_GENESIS[environment][role] === hash);
}
