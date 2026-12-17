// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network facts the package needs, read from a Trinity stack descriptor: which chains are
 * Asset Hub and People, which asset CASH is backed by, and where Coinage runs. It hard-codes no
 * network; the caller passes the descriptor of the one it runs on.
 */
import { type Result, err, ok } from "@parity/result";
import { type Location, assetHubLocal, assetHubLocalFromSibling } from "./asset.js";
import { StackDescriptorError } from "./errors.js";

/** A chain of a stack descriptor, as the Trinity stack RFC defines it. */
export interface StackChain {
    role: string;
    genesisHash: string;
    paraId?: number;
}

/** An asset a stack descriptor singles out, such as the one a wallet pays in. */
export interface StackAsset {
    role: string;
    chain: string;
    pallet: string;
    id: number;
}

/**
 * The part of a Trinity stack descriptor `conversionNetwork` reads. `@parity/trinity-stack`'s
 * `Descriptor` satisfies it, so a descriptor read with that package passes as it is.
 */
export interface StackDescriptor {
    chains: readonly StackChain[];
    assets?: readonly StackAsset[];
    coinage?: { chain: string; instance: number };
}

/** One of the two chains a conversion runs on, by its genesis hash and parachain id. */
export interface ConversionChain {
    genesisHash: string;
    paraId: number;
}

/** What a conversion needs to know about the network it runs on. */
export interface ConversionNetwork {
    assetHub: ConversionChain;
    people: ConversionChain;
    /** The asset CASH is backed by: the stack's payment asset, in Asset Hub's pallet-assets. */
    cash: {
        assetHubId: number;
        /** As Asset Hub keys it. */
        location: Location;
        /** As People keys it: through Asset Hub, its reserve. */
        locationOnPeople: Location;
    };
    /** The instance of pallet-coinage on People. */
    coinage: { instance: number };
}

/**
 * The network facts of `descriptor`. Fails unless it has exactly one Asset Hub chain and one
 * People chain, each with a parachain id, a single payment asset, which is in Asset Hub's
 * pallet-assets, and Coinage on People.
 */
export function conversionNetwork(
    descriptor: StackDescriptor,
): Result<ConversionNetwork, StackDescriptorError> {
    const assetHub = chain(descriptor, "AssetHub");
    if (!assetHub.ok) return assetHub;
    const people = chain(descriptor, "People");
    if (!people.ok) return people;

    const payment = descriptor.assets?.filter((asset) => asset.role === "payment") ?? [];
    if (payment.length !== 1) {
        return err(new StackDescriptorError("the stack names no single payment asset"));
    }
    const [cash] = payment;
    if (cash.chain !== "AssetHub" || cash.pallet !== "Assets") {
        return err(
            new StackDescriptorError("the payment asset is not in Asset Hub's pallet-assets"),
        );
    }
    if (!Number.isInteger(cash.id) || cash.id < 0 || cash.id > 0xffff_ffff) {
        return err(new StackDescriptorError("the payment asset id is not a u32"));
    }
    if (descriptor.coinage?.chain !== "People") {
        return err(new StackDescriptorError("the stack does not run Coinage on People"));
    }

    return ok({
        assetHub: assetHub.value,
        people: people.value,
        cash: {
            assetHubId: cash.id,
            location: assetHubLocal(cash.id),
            locationOnPeople: assetHubLocalFromSibling(assetHub.value.paraId, cash.id),
        },
        coinage: { instance: descriptor.coinage.instance },
    });
}

function chain(
    descriptor: StackDescriptor,
    role: "AssetHub" | "People",
): Result<ConversionChain, StackDescriptorError> {
    const [found, ...others] = descriptor.chains.filter((candidate) => candidate.role === role);
    if (found === undefined) {
        return err(new StackDescriptorError(`the stack has no ${role} chain`));
    }
    if (others.length > 0) {
        return err(new StackDescriptorError(`the stack has more than one ${role} chain`));
    }
    if (found.paraId === undefined) {
        return err(new StackDescriptorError(`the stack's ${role} chain has no parachain id`));
    }
    return ok({ genesisHash: found.genesisHash, paraId: found.paraId });
}
