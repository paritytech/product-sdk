// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// Guards on the pinned deployment table. These check the shape of each
// network's set, not that it matches the live deployment: the values come from
// the signed stacks, and `verifyDotNsAddresses` checks them against the chain.
import { isValidH160 } from "@parity/product-sdk-address";
import { describe, expect, test } from "vitest";
import { DOTNS_ADDRESSES } from "./dotns-abis.js";

describe("DOTNS_ADDRESSES", () => {
    const networks = Object.entries(DOTNS_ADDRESSES);

    test("every entry is a well-formed H160", () => {
        for (const [network, addresses] of networks) {
            for (const [name, address] of Object.entries(addresses)) {
                expect(isValidH160(address), `${network}.${name} = ${address}`).toBe(true);
            }
        }
    });

    test("no two entries of a network share an address", () => {
        // A stack listing one contract under two roles would still respond to every
        // call, so only the decode would look odd.
        for (const [network, addresses] of networks) {
            const lowercaseAddresses = Object.values(addresses).map((address) =>
                address.toLowerCase(),
            );
            expect(new Set(lowercaseAddresses).size, network).toBe(lowercaseAddresses.length);
        }
    });

    test("the resolver and the reverse resolver are different contracts", () => {
        // Critical beyond general distinctness: resolveDotNs decides whether
        // a node has a forward record by comparing the registry's resolver
        // pointer against the reverse resolver, so collapsing these two would
        // make every registered name look resolvable.
        for (const addresses of Object.values(DOTNS_ADDRESSES)) {
            expect(addresses.resolver.toLowerCase()).not.toBe(
                addresses.reverseResolver.toLowerCase(),
            );
        }
    });
});
