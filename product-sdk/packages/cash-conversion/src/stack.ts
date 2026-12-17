// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network facts the package needs, read from a Trinity stack descriptor: which chains are
 * Asset Hub and People, which asset CASH is backed by, and where Coinage runs. It hard-codes no
 * network; the caller passes the descriptor of the one it runs on.
 */
import { type Result, err, ok } from "@parity/result";
import type { SizedHex } from "polkadot-api";
import { type Location, type NetworkId, assetHubLocal, assetHubLocalFromSibling } from "./asset.js";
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
    /** The ecosystem, as hosts report it to products: `polkadot`, `kusama` or `paseo`. */
    network: string;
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
     * The network id People and Asset Hub name a signed account under, which a claim of trapped
     * assets must match exactly. Polkadot's and Kusama's runtimes name their own; Paseo's name
     * Polkadot, as the network they mirror; any other stack is named by its relay's genesis.
     */
    relayNetwork: NetworkId;
}

/**
 * The network facts of `descriptor`. Fails unless it has exactly one Asset Hub chain and one
 * People chain, each with a parachain id, a single payment asset, which is in Asset Hub's
 * pallet-assets, Coinage on People, and, on a network other than Polkadot, Kusama and Paseo, a
 * relay chain with a 32-byte genesis hash to name it by.
 */
export function conversionNetwork(
    descriptor: StackDescriptor,
): Result<ConversionNetwork, StackDescriptorError> {
    const assetHub = chain(descriptor, "AssetHub");
    if (!assetHub.ok) return assetHub;
    const people = chain(descriptor, "People");
    if (!people.ok) return people;
    const relayNetwork = relayNetworkOf(descriptor);
    if (!relayNetwork.ok) return relayNetwork;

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
            location: assetHubLocal(cash.id),
            locationOnPeople: assetHubLocalFromSibling(assetHub.value.paraId, cash.id),
        },
        coinage: { instance: descriptor.coinage.instance },
        relayNetwork: relayNetwork.value,
    });
}

function relayNetworkOf(descriptor: StackDescriptor): Result<NetworkId, StackDescriptorError> {
    switch (descriptor.network) {
        case "polkadot":
        case "paseo":
            return ok({ type: "Polkadot", value: undefined });
        case "kusama":
            return ok({ type: "Kusama", value: undefined });
    }
    const relay = descriptor.chains.find((candidate) => candidate.role === "Relay");
    if (relay === undefined) {
        return err(new StackDescriptorError("the stack has no Relay chain to name the network by"));
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(relay.genesisHash)) {
        return err(
            new StackDescriptorError("the stack's Relay chain genesis hash is not 32 bytes"),
        );
    }
    return ok({ type: "ByGenesis", value: relay.genesisHash as SizedHex<32> });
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
