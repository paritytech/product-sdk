// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The network facts read off the two stacks funding runs on, and the refusals that keep a provider
// from running against a stack that cannot carry CASH. The fixtures are the descriptors truapi-host
// bundles (rust/crates/truapi-host-cli/stacks/<name>.json, payload decoded) without the specs and
// RPC lists.

import { isErrorOf, unwrapErr, unwrapOk } from "@parity/result";
import type { SizedHex } from "polkadot-api";
import { describe, expect, it } from "vitest";
import type { Junctions, NetworkId } from "./asset.js";
import { CashConversionError, StackDescriptorError } from "./errors.js";
import { peopleUnder } from "./stack.fixture.js";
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

describe("conversionNetwork", () => {
    it("reads Paseo Next v2: CASH is asset 50000413 on Asset Hub 1500, held on People 1502", async () => {
        // Paseo's People names its accounts under Polkadot.
        const people = peopleUnder(POLKADOT_NETWORK);
        expect(unwrapOk(await conversionNetwork(people, PASEO_NEXT_V2))).toStrictEqual({
            assetHub: { genesisHash: PASEO_NEXT_V2.chains[1].genesisHash, paraId: 1500 },
            people: { genesisHash: PASEO_NEXT_V2.chains[2].genesisHash, paraId: 1502 },
            cash: cashLocations(1500, 50000413),
            coinage: { instance: 0 },
            relayNetwork: POLKADOT_NETWORK,
        });
    });

    it("reads Polkadot: the same shape with its own ids, so nothing names Paseo", async () => {
        const people = peopleUnder(POLKADOT_NETWORK);
        expect(unwrapOk(await conversionNetwork(people, POLKADOT))).toStrictEqual({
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
            const read = unwrapOk(await conversionNetwork(peopleUnder(network), POLKADOT));
            expect(read.relayNetwork).toEqual(network);
        },
    );

    it("reads the network of a universal location that is the network alone", async () => {
        const people = peopleAt({
            type: "X1",
            value: { type: "GlobalConsensus", value: POLKADOT_NETWORK },
        });
        expect(unwrapOk(await conversionNetwork(people, POLKADOT)).relayNetwork).toEqual(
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
            const error = unwrapErr(await conversionNetwork(peopleAt(universal), POLKADOT));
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
        const error = unwrapErr(await conversionNetwork(people, POLKADOT));
        expect(isErrorOf(error, CashConversionError)).toBe(true);
        expect(error.cause).toBe(down);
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
        const error = unwrapErr(await conversionNetwork(peopleUnder(), descriptor));
        expect(isErrorOf(error, StackDescriptorError)).toBe(true);
        expect(error.message).toMatch(message);
    });
});
