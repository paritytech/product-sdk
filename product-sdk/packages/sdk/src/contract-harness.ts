// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Types for the contract tests: a preset client with chosen pallets or runtime
 * APIs taken out, the negative control for a contract that requires them.
 *
 * Imported only from contract tests: it ships in the published `src`, but
 * `dist` does not contain it.
 */

/** The parts of a typed chain API that are keyed by pallet or runtime API name. */
type PalletKeyPart = "query" | "tx" | "event" | "constants" | "view" | "apis";

/** `Client` with `PalletName` taken out of every pallet-keyed part of its `Chain`. */
export type WithoutPallets<Client, Chain extends keyof Client, PalletName extends string> = Omit<
    Client,
    Chain
> & {
    [Key in Chain]: {
        [Part in keyof Client[Key]]: Part extends PalletKeyPart
            ? Omit<Client[Key][Part], PalletName>
            : Client[Key][Part];
    };
};
