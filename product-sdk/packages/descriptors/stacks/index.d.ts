// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { ENVIRONMENTS, STACK_GENESIS } from "./generated/values.js";

export * from "./generated/values.js";

export type Environment = (typeof ENVIRONMENTS)[number];
export type StackRole = keyof (typeof STACK_GENESIS)[Environment];

/** The environment whose stack lists `genesisHash` for `role`, in any letter case. */
export declare function environmentOfGenesis(
    role: StackRole,
    genesisHash: string,
): Environment | undefined;
