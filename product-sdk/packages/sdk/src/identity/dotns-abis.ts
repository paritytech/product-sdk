// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Minimal ABIs for the dotNS contracts: the read and write methods this module
 * calls, and nothing else. Sourced from `paritytech/dotns` (`contracts/registry`,
 * `contracts/resolvers`, `contracts/registrars`, `contracts/pop`).
 */
import type { AbiEntry } from "@parity/product-sdk-contracts";
import { type Environment, STACK_DOTNS } from "@parity/product-sdk-descriptors/stacks";
import type { DotNsAddresses } from "./dotns-addresses.js";

/**
 * `DotnsRegistry` — node → resolver / owner, plus the owner-gated pointer write.
 *
 * `setResolver` is needed because registration parks `records[node].resolver` on
 * the reverse resolver, so the pointer must be moved once before any address
 * record is readable.
 */
export const DOTNS_REGISTRY_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "resolver",
        inputs: [{ name: "node", type: "bytes32" }],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "owner",
        inputs: [{ name: "node", type: "bytes32" }],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
    {
        // The registry's own authorisation rule: the owner, an address approved
        // for the token, or an operator approved for all of the owner's tokens.
        // False for a node that does not exist.
        type: "function",
        name: "isAuthorised",
        inputs: [
            { name: "node", type: "bytes32" },
            { name: "account", type: "address" },
        ],
        outputs: [{ name: "authorisedFlag", type: "bool" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "setResolver",
        inputs: [
            { name: "node", type: "bytes32" },
            { name: "resolverAddr", type: "address" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
];

/**
 * `DotnsContentResolver` — the text records a name publishes, such as a
 * product's `manifest` and a person's `profile`. The read alone; the write is
 * {@link DOTNS_CONTENT_RESOLVER_WRITE_ABI}.
 */
export const DOTNS_CONTENT_RESOLVER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "text",
        inputs: [
            { name: "node", type: "bytes32" },
            { name: "key", type: "string" },
        ],
        outputs: [{ name: "value", type: "string" }],
        stateMutability: "view",
    },
];

/**
 * `DotnsContentResolver.setText`, gated by the registry's `isAuthorised`.
 * Kept apart from the read ABI as {@link DOTNS_RESOLVER_WRITE_ABI} is, so a
 * reader's bundle carries no write.
 */
export const DOTNS_CONTENT_RESOLVER_WRITE_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "setText",
        inputs: [
            { name: "node", type: "bytes32" },
            { name: "key", type: "string" },
            { name: "value", type: "string" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
];

/** `DotnsResolver` — node → resolved address. */
export const DOTNS_RESOLVER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "addressOf",
        inputs: [{ name: "node", type: "bytes32" }],
        outputs: [{ name: "value", type: "address" }],
        stateMutability: "view",
    },
];

/** `DotnsReverseResolver` — account → primary name. */
export const DOTNS_REVERSE_RESOLVER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "nameOf",
        inputs: [{ name: "addr", type: "address" }],
        outputs: [{ name: "name", type: "string" }],
        stateMutability: "view",
    },
];

/** `DotnsResolver` write — set a node's resolved address (owner-gated). */
export const DOTNS_RESOLVER_WRITE_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "setAddress",
        inputs: [
            { name: "node", type: "bytes32" },
            { name: "value", type: "address" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
    },
];

/** The fields of `IDotnsRegistrarController.Registration`, in order. */
const REGISTRATION_COMPONENTS = [
    { name: "label", type: "string" },
    { name: "owner", type: "address" },
    { name: "secret", type: "bytes32" },
    { name: "reserved", type: "bool" },
    { name: "maxPrice", type: "uint256" },
    { name: "pricingVersion", type: "uint256" },
];

/**
 * `DotnsRegistrarController` — the commit-reveal registration flow. `register`
 * is payable; the value is the price from {@link DOTNS_POP_RULES_ABI}.
 * `Registration` = (label, owner, secret, reserved, maxPrice, pricingVersion).
 * `commit` stamps the commitment with the current pricing version, and
 * `register` requires the registration to carry that same version and a
 * `maxPrice` at or above what it charges.
 */
export const DOTNS_REGISTRAR_CONTROLLER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "available",
        inputs: [{ name: "label", type: "string" }],
        outputs: [{ name: "isAvailable", type: "bool" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "minCommitmentAge",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "maxCommitmentAge",
        inputs: [],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "makeCommitment",
        inputs: [
            {
                name: "registration",
                type: "tuple",
                components: REGISTRATION_COMPONENTS,
            },
        ],
        outputs: [{ name: "commitment", type: "bytes32" }],
        stateMutability: "pure",
    },
    {
        type: "function",
        name: "commit",
        inputs: [{ name: "commitment", type: "bytes32" }],
        outputs: [],
        stateMutability: "nonpayable",
    },
    {
        // When the commitment landed, as a block timestamp. Zero until it lands
        // and again once `register` consumes it.
        type: "function",
        name: "commitments",
        inputs: [{ name: "hash", type: "bytes32" }],
        outputs: [{ name: "timestamp", type: "uint256" }],
        stateMutability: "view",
    },
    {
        // The pricing version `commit` stamped the commitment with.
        type: "function",
        name: "committedPricingVersion",
        inputs: [{ name: "hash", type: "bytes32" }],
        outputs: [{ name: "version", type: "uint256" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "register",
        inputs: [
            {
                name: "registration",
                type: "tuple",
                components: REGISTRATION_COMPONENTS,
            },
        ],
        outputs: [],
        stateMutability: "payable",
    },
];

/**
 * `PopRules` — registration pricing.
 *
 * `price` is the label-only cost and runs no eligibility rules, so it is not
 * what `register` charges. `register` charges the owner-aware price, whoever
 * pays, at the pricing version the commitment was stamped with:
 * `priceWithoutCheckAtVersion(label, owner, version).price`. `pricingVersion`
 * is the version a commitment made now is stamped with, and
 * `priceWithoutCheck` prices at that current version.
 *
 * `PopStatus` encodes as `uint8`: 0 NoStatus, 1 PopLite, 2 PopFull, 3 Reserved.
 */
export const DOTNS_POP_RULES_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "price",
        inputs: [{ name: "name", type: "string" }],
        outputs: [{ name: "cost", type: "uint256" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "priceWithoutCheck",
        inputs: [
            { name: "name", type: "string" },
            { name: "userAddress", type: "address" },
        ],
        outputs: [
            {
                name: "metadata",
                type: "tuple",
                components: [
                    { name: "price", type: "uint256" },
                    { name: "status", type: "uint8" },
                    { name: "userStatus", type: "uint8" },
                    { name: "message", type: "string" },
                ],
            },
        ],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "priceWithoutCheckAtVersion",
        inputs: [
            { name: "name", type: "string" },
            { name: "userAddress", type: "address" },
            { name: "pricingVersionValue", type: "uint256" },
        ],
        outputs: [
            {
                name: "metadata",
                type: "tuple",
                components: [
                    { name: "price", type: "uint256" },
                    { name: "status", type: "uint8" },
                    { name: "userStatus", type: "uint8" },
                    { name: "message", type: "string" },
                ],
            },
        ],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "isBaseNameReserved",
        inputs: [{ name: "baseName", type: "string" }],
        outputs: [
            { name: "isReserved", type: "bool" },
            { name: "reservationOwner", type: "address" },
            { name: "expiryTimestamp", type: "uint64" },
        ],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "classifyName",
        inputs: [{ name: "name", type: "string" }],
        outputs: [
            { name: "requirement", type: "uint8" },
            { name: "message", type: "string" },
        ],
        stateMutability: "pure",
    },
    {
        type: "function",
        name: "pricingVersion",
        inputs: [],
        outputs: [{ name: "modelVersion", type: "uint256" }],
        stateMutability: "view",
    },
];

/**
 * `IDotnsProtocolRegistry`: the two TLD getters, the role lookup and the
 * release the deployment declares.
 *
 * The TLD is per network: `initialize(tldLabel)` fixes it once at deployment
 * and there is no setter, so these are immutable for the life of a deployment.
 * `tld()` returns the suffix with its leading dot (`".paseo"`); `tldNode()`
 * returns `namehash(0, labelhash(label))`, which is derivable from the suffix
 * and so is read only as a cross-check.
 *
 * Deployments predating `dotns` `b4096968` have neither getter — the TLD was a
 * compile-time constant there — and revert with an empty payload.
 *
 * `protocolVersion()` returns the dotNS release as a semver string (`"2.0.1"`).
 */
export const DOTNS_PROTOCOL_REGISTRY_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "tld",
        inputs: [],
        outputs: [{ name: "suffix", type: "string" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "tldNode",
        inputs: [],
        outputs: [{ name: "node", type: "bytes32" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "get",
        inputs: [{ name: "key", type: "bytes32" }],
        outputs: [{ name: "addr", type: "address" }],
        stateMutability: "view",
    },
    {
        type: "function",
        name: "protocolVersion",
        inputs: [],
        outputs: [{ name: "semver", type: "string" }],
        stateMutability: "view",
    },
];

/**
 * `DotnsNameWhitelist.granteeOfNode`: the account holding a live governance
 * grant of a node, or the zero address when none does. Present from dotNS
 * 2.0.1, where `register` refuses a name under a live grant.
 */
export const DOTNS_NAME_WHITELIST_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "granteeOfNode",
        inputs: [{ name: "node", type: "bytes32" }],
        outputs: [{ name: "winner", type: "address" }],
        stateMutability: "view",
    },
];

/**
 * `RootGatewayDispatcher.TARGET`, the PoP controller it forwards to. `immutable`,
 * so a rotation means a new dispatcher and a new pallet value, which is why
 * discovery starts at the pallet rather than here. Only a network whose pallet
 * still stores a dispatcher takes this hop; the others store the controller.
 */
export const DOTNS_ROOT_GATEWAY_DISPATCHER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "TARGET",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
];

/** `DotnsPopController.protocolRegistry`, the only hop that names the registry. */
export const DOTNS_POP_CONTROLLER_ABI: AbiEntry[] = [
    {
        type: "function",
        name: "protocolRegistry",
        inputs: [],
        outputs: [{ name: "", type: "address" }],
        stateMutability: "view",
    },
];

/** `IPopRules.PopStatus`. Ordering is meaningful: a user meets a tier when `userStatus >= status`. */
export const POP_STATUS = { NoStatus: 0, PopLite: 1, PopFull: 2, Reserved: 3 } as const;

/** The addresses this module calls, out of a stack's `dotns` map. */
function addressesOf(dotns: (typeof STACK_DOTNS)[Environment]): DotNsAddresses {
    return {
        registry: dotns.registry,
        reverseResolver: dotns.reverseResolver,
        resolver: dotns.resolver,
        registrarController: dotns.controller,
        popRules: dotns.popRules,
        protocolRegistry: dotns.protocolRegistry,
    };
}

/**
 * The deployed dotNS addresses of each network, as its signed Trinity stack
 * lists them. Polkadot and devnet each have their own deployment; Paseo Next v2
 * and previewnet share the same addresses. The TLD differs per network (`dot` on
 * Polkadot and devnet, `paseo` on Paseo Next v2, `testnet` on previewnet). The pinned address source uses the set of the network whose
 * Asset Hub genesis is the one the runtime is connected to.
 *
 * Five answer `DotnsProtocolRegistry.get(bytes32)` under the keys in
 * `DOTNS_REGISTRY_KEYS`, two of which differ from the field name used here.
 * `protocolRegistry` has no key and comes from the gateway walk.
 *
 * Pinned when the package is built: re-verify after a redeploy, or have the
 * client do it with `verifyDotNsAddresses`.
 */
export const DOTNS_ADDRESSES: Readonly<Record<Environment, DotNsAddresses>> = {
    polkadot: addressesOf(STACK_DOTNS.polkadot),
    paseo: addressesOf(STACK_DOTNS.paseo),
    previewnet: addressesOf(STACK_DOTNS.previewnet),
    devnet: addressesOf(STACK_DOTNS.devnet),
};
