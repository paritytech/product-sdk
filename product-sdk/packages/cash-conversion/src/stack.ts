// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network facts the package needs: which chains are Asset Hub and People, which asset CASH is
 * backed by, and where Coinage runs. It hard-codes no network: it finds the stack of the Asset Hub
 * the caller is connected to among those `@parity/product-sdk-descriptors` carries, or reads the
 * Trinity stack descriptor the caller passes.
 */
import {
    STACK_COINAGE,
    STACK_GENESIS,
    STACK_PARA_IDS,
    STACK_PAYMENT_ASSETS,
    environmentOfGenesis,
} from "@parity/product-sdk-descriptors/stacks";
import { type Result, err, normalizeError, ok } from "@parity/result";
import { type Location, assetHubLocal, assetHubLocalFromSibling } from "./asset.js";
import { CashConversionError, StackDescriptorError } from "./errors.js";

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
 * The part of papi's `PolkadotClient` the connected chain's genesis hash is read from, so a
 * client fits as it is.
 */
export interface ChainSpecSource {
    getChainSpecData(): Promise<{ genesisHash: string }>;
}

/**
 * The network facts of the Asset Hub `chain` is connected to. Without a `descriptor` they come
 * from the stack `@parity/product-sdk-descriptors` carries for that Asset Hub, found by its
 * genesis hash. On a network that package does not know, the caller passes the network's Trinity
 * stack descriptor.
 *
 * Fails with a `StackDescriptorError` when no known stack has the connected Asset Hub, when
 * `descriptor` is of another Asset Hub than the connected one, and unless the stack has exactly
 * one Asset Hub chain and one People chain, each with a parachain id, a single payment asset,
 * which is in Asset Hub's pallet-assets, and Coinage on People. Fails as well when Asset Hub does
 * not answer.
 */
export async function conversionNetwork(
    chain: { raw: { assetHub: ChainSpecSource } },
    descriptor?: StackDescriptor,
): Promise<Result<ConversionNetwork, CashConversionError>> {
    let connected: string;
    try {
        connected = (await chain.raw.assetHub.getChainSpecData()).genesisHash;
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
    const stack = descriptor ?? knownStack(connected);
    if (stack === undefined) {
        return err(
            new StackDescriptorError(
                `no known stack has an Asset Hub with genesis ${connected}: pass the network's stack descriptor`,
            ),
        );
    }
    const network = networkOf(stack);
    if (
        network.ok &&
        network.value.assetHub.genesisHash.toLowerCase() !== connected.toLowerCase()
    ) {
        return err(
            new StackDescriptorError(
                "the stack descriptor is of another Asset Hub than the connected one",
            ),
        );
    }
    return network;
}

/** The stack `@parity/product-sdk-descriptors` carries for the Asset Hub with this genesis hash. */
function knownStack(assetHubGenesis: string): StackDescriptor | undefined {
    const environment = environmentOfGenesis("AssetHub", assetHubGenesis);
    if (environment === undefined) return undefined;
    const chainOf = (role: "AssetHub" | "People"): StackChain => ({
        role,
        genesisHash: STACK_GENESIS[environment][role],
        paraId: STACK_PARA_IDS[environment][role],
    });
    return {
        chains: [chainOf("AssetHub"), chainOf("People")],
        assets: [{ role: "payment", ...STACK_PAYMENT_ASSETS[environment] }],
        coinage: STACK_COINAGE[environment],
    };
}

function networkOf(descriptor: StackDescriptor): Result<ConversionNetwork, StackDescriptorError> {
    const assetHub = stackChain(descriptor, "AssetHub");
    if (!assetHub.ok) return assetHub;
    const people = stackChain(descriptor, "People");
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

function stackChain(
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
