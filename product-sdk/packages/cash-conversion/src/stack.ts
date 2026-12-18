// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * The network facts the package needs. A stack says which chains are Asset Hub and People, which
 * asset CASH is backed by, and where Coinage runs; People itself says which network it names an
 * account under. It hard-codes no network: it finds the stack of the Asset Hub the caller is
 * connected to among those `@parity/product-sdk-descriptors` carries, or reads the Trinity stack
 * descriptor the caller passes.
 */
import {
    STACK_COINAGE,
    STACK_GENESIS,
    STACK_PARA_IDS,
    STACK_PAYMENT_ASSETS,
    environmentOfGenesis,
} from "@parity/product-sdk-descriptors/stacks";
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
 * The part of papi's `PolkadotClient` the connected chain's genesis hash is read from, so a
 * client fits as it is.
 */
export interface ChainSpecSource {
    getChainSpecData(): Promise<{ genesisHash: string }>;
}

/**
 * The People constant the network is read from. A typed People API satisfies it;
 * `chains.typecheck.ts` checks the descriptors do.
 */
export interface PeopleNetworkReads {
    constants: { PolkadotXcm: { UniversalLocation(): Promise<Junctions> } };
}

/**
 * The network facts of the Asset Hub `chain` is connected to, with the network People names an
 * account under read from People. Without a `descriptor` the stack is the one
 * `@parity/product-sdk-descriptors` carries for that Asset Hub, found by its genesis hash. On a
 * network that package does not know, the caller passes the network's Trinity stack descriptor.
 *
 * Fails with a `StackDescriptorError` when no known stack has the connected Asset Hub, when
 * `descriptor` is of another Asset Hub than the connected one, and unless the stack has exactly
 * one Asset Hub chain and one People chain, each with a parachain id, a single payment asset,
 * which is in Asset Hub's pallet-assets, and Coinage on People. Fails as well when Asset Hub or
 * People does not answer, or when People's universal location does not start with a network.
 */
export async function conversionNetwork(
    chain: { raw: { assetHub: ChainSpecSource }; individuality: PeopleNetworkReads },
    descriptor?: StackDescriptor,
): Promise<Result<ConversionNetwork, CashConversionError>> {
    const connected = await attempt(
        async () => (await chain.raw.assetHub.getChainSpecData()).genesisHash,
    );
    if (!connected.ok) return connected;
    const stack = descriptor ?? knownStack(connected.value);
    if (stack === undefined) {
        return err(
            new StackDescriptorError(
                `no known stack has an Asset Hub with genesis ${connected.value}: pass the network's stack descriptor`,
            ),
        );
    }
    const facts = stackFacts(stack);
    if (!facts.ok) return facts;
    if (facts.value.assetHub.genesisHash.toLowerCase() !== connected.value.toLowerCase()) {
        return err(
            new StackDescriptorError(
                "the stack descriptor is of another Asset Hub than the connected one",
            ),
        );
    }
    const relayNetwork = await relayNetworkOf(chain.individuality);
    if (!relayNetwork.ok) return relayNetwork;
    return ok({ ...facts.value, relayNetwork: relayNetwork.value });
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

/** What a stack says of the network: everything but the network People names an account under. */
function stackFacts(
    descriptor: StackDescriptor,
): Result<Omit<ConversionNetwork, "relayNetwork">, StackDescriptorError> {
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
            location: assetHubLocal(cash.id),
            locationOnPeople: assetHubLocalFromSibling(assetHub.value.paraId, cash.id),
        },
        coinage: { instance: descriptor.coinage.instance },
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
