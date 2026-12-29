// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The network facts read off the two stacks funding runs on, and the refusals that keep a provider
// from running against a stack that cannot carry CASH. The fixtures are the descriptors truapi-host
// bundles (rust/crates/truapi-host-cli/stacks/<name>.json, payload decoded) without the specs and
// RPC lists. What a known stack holds is read from `@parity/product-sdk-descriptors`, so these
// tests follow a stack copy that is refreshed there.

import {
    ENVIRONMENTS,
    STACK_COINAGE,
    STACK_GENESIS,
    STACK_PARA_IDS,
    STACK_PAYMENT_ASSETS,
} from "@parity/product-sdk-descriptors/stacks";
import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { SizedHex } from "polkadot-api";
import { describe, expect, it } from "vitest";
import type { Junctions, NetworkId } from "./asset.js";
import { CashConversionError, StackDescriptorError } from "./errors.js";
import { connectedTo, peopleUnder } from "./stack.fixture.js";
import { type PeopleNetworkReads, type StackDescriptor, conversionNetwork } from "./stack.js";

/** Paseo Next v2. */
const PASEO_NEXT_V2: StackDescriptor = {
    chains: [
        {
            genesisHash: "0x374057be67b355151f271ff70c3db98308c62c8adc48dc6724b6a009a1a014fd",
            role: "Relay",
        },
        {
            genesisHash: "0x4349b00e54897e21196fd331015fc5be0f14e118beb0375ed2bb1793737bb57a",
            paraId: 1500,
            role: "AssetHub",
        },
        {
            genesisHash: "0x4a2b5b737de1da59e209b0000a876ec2fa20035dc34fd292a848da32d255ad48",
            paraId: 1502,
            role: "People",
        },
        {
            genesisHash: "0x8cfe6717dc4becfda2e13c488a1e2061ff2dfee96e7d031157f72d36716c0a22",
            paraId: 1501,
            role: "Bulletin",
        },
    ],
    assets: [{ chain: "AssetHub", id: 50000413, pallet: "Assets", role: "payment" }],
    coinage: { chain: "People", instance: 0 },
};

/** Polkadot, as PCF signs it. */
const POLKADOT: StackDescriptor = {
    chains: [
        {
            genesisHash: "0x91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3",
            role: "Relay",
        },
        {
            genesisHash: "0x68d56f15f85d3136970ec16946040bc1752654e906147f7e43e9d539d7c3de2f",
            paraId: 1000,
            role: "AssetHub",
        },
        {
            genesisHash: "0x67fa177a097bfa18f77ea95ab56e9bcdfeb0e5b8a40e46298bb93e16b6fc5008",
            paraId: 1004,
            role: "People",
        },
    ],
    assets: [{ chain: "AssetHub", id: 7873, pallet: "Assets", role: "payment" }],
    coinage: { chain: "People", instance: 0 },
};

const cashLocations = (assetHubParaId: number, assetId: number) => ({
    location: {
        parents: 0,
        interior: {
            type: "X2",
            value: [
                { type: "PalletInstance", value: 50 },
                { type: "GeneralIndex", value: BigInt(assetId) },
            ],
        },
    },
    locationOnPeople: {
        parents: 1,
        interior: {
            type: "X3",
            value: [
                { type: "Parachain", value: assetHubParaId },
                { type: "PalletInstance", value: 50 },
                { type: "GeneralIndex", value: BigInt(assetId) },
            ],
        },
    },
});

const POLKADOT_NETWORK: NetworkId = { type: "Polkadot", value: undefined };

/** A People whose universal location is `universal`. */
const peopleAt = (universal: Junctions): PeopleNetworkReads => ({
    constants: { PolkadotXcm: { UniversalLocation: async () => universal } },
});

/** The genesis hash of a fixture's Asset Hub, which a client of that network is connected to. */
const assetHubOf = (descriptor: StackDescriptor) => descriptor.chains[1].genesisHash;

describe("conversionNetwork", () => {
    it.each(ENVIRONMENTS)(
        "finds the %s stack by the Asset Hub the client is connected to",
        async (environment) => {
            const genesis = STACK_GENESIS[environment];
            const paraIds = STACK_PARA_IDS[environment];
            const cashId = STACK_PAYMENT_ASSETS[environment].id;
            const network = await conversionNetwork(connectedTo(genesis.AssetHub));
            expect(unwrapOk(network)).toStrictEqual({
                assetHub: { genesisHash: genesis.AssetHub, paraId: paraIds.AssetHub },
                people: { genesisHash: genesis.People, paraId: paraIds.People },
                cash: cashLocations(paraIds.AssetHub, cashId),
                coinage: { instance: STACK_COINAGE[environment].instance },
                relayNetwork: POLKADOT_NETWORK,
            });
        },
    );

    it("refuses an Asset Hub no known stack has, and asks for its descriptor", async () => {
        const error = unwrapErr(await conversionNetwork(connectedTo(`0x${"00".repeat(32)}`)));
        expect(isErrorOf(error, StackDescriptorError)).toBe(true);
        expect(error.message).toMatch(/no known stack has an Asset Hub with genesis 0x0000/);
        expect(error.message).toMatch(/pass the network's stack descriptor/);
    });

    it("returns an Asset Hub that did not answer on the error channel", async () => {
        const chain = connectedTo(assetHubOf(POLKADOT));
        chain.raw.assetHub.getChainSpecData = async () => {
            throw new Error("socket closed");
        };
        const error = unwrapErr(await conversionNetwork(chain));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.message).toBe("socket closed");
    });

    it("reads Paseo Next v2 off its descriptor: CASH is asset 50000413 on Asset Hub 1500, held on People 1502", async () => {
        // Paseo's People names its accounts under Polkadot.
        const network = await conversionNetwork(
            connectedTo(assetHubOf(PASEO_NEXT_V2), peopleUnder(POLKADOT_NETWORK)),
            PASEO_NEXT_V2,
        );
        expect(unwrapOk(network)).toStrictEqual({
            assetHub: { genesisHash: PASEO_NEXT_V2.chains[1].genesisHash, paraId: 1500 },
            people: { genesisHash: PASEO_NEXT_V2.chains[2].genesisHash, paraId: 1502 },
            cash: cashLocations(1500, 50000413),
            coinage: { instance: 0 },
            relayNetwork: POLKADOT_NETWORK,
        });
    });

    it("reads Polkadot off its descriptor: the same shape with its own ids, so nothing names Paseo", async () => {
        const network = await conversionNetwork(connectedTo(assetHubOf(POLKADOT)), POLKADOT);
        expect(unwrapOk(network)).toStrictEqual({
            assetHub: { genesisHash: POLKADOT.chains[1].genesisHash, paraId: 1000 },
            people: { genesisHash: POLKADOT.chains[2].genesisHash, paraId: 1004 },
            cash: cashLocations(1000, 7873),
            coinage: { instance: 0 },
            relayNetwork: POLKADOT_NETWORK,
        });
    });

    it.each<[string, NetworkId]>([
        ["Kusama", { type: "Kusama", value: undefined }],
        ["a genesis hash", { type: "ByGenesis", value: `0x${"0c".repeat(32)}` as SizedHex<32> }],
    ])(
        "takes the network from People, here %s: a claim must name the one People does",
        async (_, network) => {
            const chain = connectedTo(assetHubOf(POLKADOT), peopleUnder(network));
            expect(unwrapOk(await conversionNetwork(chain, POLKADOT)).relayNetwork).toEqual(
                network,
            );
        },
    );

    it("reads the network of a universal location that is the network alone", async () => {
        const people = peopleAt({
            type: "X1",
            value: { type: "GlobalConsensus", value: POLKADOT_NETWORK },
        });
        const chain = connectedTo(assetHubOf(POLKADOT), people);
        expect(unwrapOk(await conversionNetwork(chain, POLKADOT)).relayNetwork).toEqual(
            POLKADOT_NETWORK,
        );
    });

    it.each<[string, Junctions]>([
        ["empty", { type: "Here", value: undefined }],
        ["a parachain alone", { type: "X1", value: { type: "Parachain", value: 1004 } }],
        [
            "a parachain before its network",
            {
                type: "X2",
                value: [
                    { type: "Parachain", value: 1004 },
                    { type: "GlobalConsensus", value: POLKADOT_NETWORK },
                ],
            },
        ],
    ])(
        "refuses a People whose universal location is %s: no network to claim under",
        async (_, universal) => {
            const chain = connectedTo(assetHubOf(POLKADOT), peopleAt(universal));
            const error = unwrapErr(await conversionNetwork(chain, POLKADOT));
            expect(isErrorOf(error, CashConversionError)).toBe(true);
            expect(error.message).toMatch(/does not start with a network/);
        },
    );

    it("fails when People does not answer, with what it threw as the cause", async () => {
        const down = new Error("People is unreachable");
        const people: PeopleNetworkReads = {
            constants: {
                PolkadotXcm: {
                    UniversalLocation: async () => {
                        throw down;
                    },
                },
            },
        };
        const chain = connectedTo(assetHubOf(POLKADOT), people);
        const error = unwrapErr(await conversionNetwork(chain));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.cause).toBe(down);
    });

    it("reads the descriptor it is passed, not the known stack of the same Asset Hub", async () => {
        const forked = { ...POLKADOT, assets: [{ ...POLKADOT.assets![0], id: 1984 }] };
        const network = await conversionNetwork(connectedTo(assetHubOf(POLKADOT)), forked);
        expect(unwrapOk(network).cash).toStrictEqual(cashLocations(1000, 1984));
    });

    it("takes a descriptor that spells the genesis hash in another letter case than the chain", async () => {
        const shouted = {
            ...POLKADOT,
            chains: POLKADOT.chains.map((chain) => ({
                ...chain,
                genesisHash: `0x${chain.genesisHash.slice(2).toUpperCase()}`,
            })),
        };
        const network = await conversionNetwork(connectedTo(assetHubOf(POLKADOT)), shouted);
        expect(unwrapOk(network).assetHub.paraId).toBe(1000);
    });

    it("refuses a descriptor of another Asset Hub than the connected one", async () => {
        const error = unwrapErr(
            await conversionNetwork(connectedTo(assetHubOf(POLKADOT)), PASEO_NEXT_V2),
        );
        expect(isErrorOf(error, StackDescriptorError)).toBe(true);
        expect(error.message).toMatch(/another Asset Hub than the connected one/);
    });

    it.each<[string, StackDescriptor, RegExp]>([
        [
            "no People chain",
            { ...POLKADOT, chains: POLKADOT.chains.slice(0, 2) },
            /no People chain/,
        ],
        [
            "two People chains",
            { ...POLKADOT, chains: [...POLKADOT.chains, { ...POLKADOT.chains[2], paraId: 2004 }] },
            /more than one People chain/,
        ],
        [
            "an Asset Hub without a parachain id",
            {
                ...POLKADOT,
                chains: [{ ...POLKADOT.chains[1], paraId: undefined }, POLKADOT.chains[2]],
            },
            /AssetHub chain has no parachain id/,
        ],
        ["no payment asset", { ...POLKADOT, assets: [] }, /no single payment asset/],
        [
            "two payment assets",
            { ...POLKADOT, assets: [POLKADOT.assets![0], { ...POLKADOT.assets![0], id: 1984 }] },
            /no single payment asset/,
        ],
        [
            "a payment asset outside Asset Hub's pallet-assets",
            { ...POLKADOT, assets: [{ ...POLKADOT.assets![0], pallet: "ForeignAssets" }] },
            /not in Asset Hub's pallet-assets/,
        ],
        [
            "a payment asset id that is not a u32",
            { ...POLKADOT, assets: [{ ...POLKADOT.assets![0], id: 1.5 }] },
            /not a u32/,
        ],
        ["no Coinage", { ...POLKADOT, coinage: undefined }, /does not run Coinage on People/],
        [
            "Coinage elsewhere",
            { ...POLKADOT, coinage: { chain: "AssetHub", instance: 0 } },
            /does not run Coinage on People/,
        ],
    ])("refuses a stack with %s", async (_, descriptor, message) => {
        const error = unwrapErr(
            await conversionNetwork(connectedTo(assetHubOf(POLKADOT)), descriptor),
        );
        expect(isErrorOf(error, StackDescriptorError)).toBe(true);
        expect(error.message).toMatch(message);
    });
});
