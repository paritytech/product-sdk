// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import type { SdkError } from "@parity/product-sdk-errors";

/**
 * Error on the `Err` channel of a dotNS registry read/write. Implements the
 * cross-package {@link SdkError} marker so `isSdkError(e)` recognizes it.
 *
 * `reason` distinguishes the failure kind so callers can branch without string
 * matching.
 */
export type DotNsErrorReason =
    | "InvalidName" // name failed isValidDotNsName
    | "InvalidTld" // the deployment reported a TLD we cannot use, or the caller supplied an inconsistent one
    | "TldMismatch" // a well-formed name, but rooted at another deployment's TLD
    | "MissingOrigin" // a write was requested without the submitting account
    | "InvalidOrigin" // the submitting account was supplied, but is not a decodable SS58 address
    | "Unauthorised" // the submitting account is not authorized for the node a write targets, by the registry's `isAuthorised`: not its owner, nor approved by the owner
    | "NameUnavailable" // already registered
    | "NameReserved" // governance-held, under a live governance grant, or under a live reservation that PopRules applies to this owner
    | "OwnerStatusInsufficient" // the owner lacks the personhood tier the label requires
    | "PriceExceedsMax" // register would charge more than the registration's `maxPrice`
    | "PricingVersionChanged" // the commitment landed under another pricing version than the registration carries, so it can never be registered: prepare again
    | "UnknownNetwork" // the pinned addresses were requested on a chain that is not a known network's Asset Hub
    | "AddressDiscovery" // the gateway walk could not locate the deployment
    | "AddressMismatch" // a discovered address disagrees with the one in use
    | "RegistryCall" // an on-chain read or contract call failed
    | "Decode"; // the contract returned something we couldn't decode

export class DotNsError extends Error implements SdkError {
    readonly isSdkError = true as const;
    readonly source = "dotns";
    readonly reason: DotNsErrorReason;

    constructor(reason: DotNsErrorReason, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "DotNsError";
        this.reason = reason;
    }
}
