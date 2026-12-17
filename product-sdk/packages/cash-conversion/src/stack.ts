// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network facts the package needs. A Trinity stack descriptor says which chains are Asset Hub
 * and People, which asset CASH is backed by, and where Coinage runs; People itself says which
 * network it names an account under. No network is hard-coded: the caller passes the descriptor
 * of the one it runs on and its People chain.
 */
import { type Result, err, ok } from "@parity/result";
import {
    type Junctions,
    type Location,
    type NetworkId,
    assetHubLocal,
    assetHubLocalFromSibling,
} from "./asset.js";
import { CashConversionError, StackDescriptorError, attempt } from "./errors.js";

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
        /** As Asset Hub keys it. */
        location: Location;
        /** As People keys it: through Asset Hub, its reserve. */
        locationOnPeople: Location;
    };
    /** The instance of pallet-coinage on People. */
    coinage: { instance: number };
    /**
     * The network id People names a signed account under, which a claim of trapped assets must
     * match exactly: the network People's universal location starts with.
     */
    relayNetwork: NetworkId;
}

/**
 * The People constant the network is read from. A typed People API satisfies it;
 * `chains.typecheck.ts` checks the descriptors do.
 */
export interface PeopleNetworkReads {
    constants: { PolkadotXcm: { UniversalLocation(): Promise<Junctions> } };
}

/**
 * The network facts of `descriptor`, with the network People names an account under read from
 * `people`. Fails with a `StackDescriptorError` unless the descriptor has exactly one Asset Hub
 * chain and one People chain, each with a parachain id, a single payment asset, which is in Asset
 * Hub's pallet-assets, and Coinage on People. Fails as well when People does not answer, or when
 * its universal location does not start with a network.
 */
export async function conversionNetwork(
    people: PeopleNetworkReads,
    descriptor: StackDescriptor,
): Promise<Result<ConversionNetwork, CashConversionError>> {
    const assetHub = chain(descriptor, "AssetHub");
    if (!assetHub.ok) return assetHub;
    const peopleChain = chain(descriptor, "People");
    if (!peopleChain.ok) return peopleChain;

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
    const relayNetwork = await relayNetworkOf(people);
    if (!relayNetwork.ok) return relayNetwork;

    return ok({
        assetHub: assetHub.value,
        people: peopleChain.value,
        cash: {
            location: assetHubLocal(cash.id),
            locationOnPeople: assetHubLocalFromSibling(assetHub.value.paraId, cash.id),
        },
        coinage: { instance: descriptor.coinage.instance },
        relayNetwork: relayNetwork.value,
    });
}

/** The network People's universal location starts with. */
function relayNetworkOf(
    people: PeopleNetworkReads,
): Promise<Result<NetworkId, CashConversionError>> {
    return attempt(async () => {
        const universal = await people.constants.PolkadotXcm.UniversalLocation();
        const first = universal.type === "X1" ? universal.value : universal.value?.[0];
        if (first?.type !== "GlobalConsensus") {
            throw new CashConversionError(
                "People's universal location does not start with a network",
            );
        }
        return first.value;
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
