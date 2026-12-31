// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
// The trap key against a SCALE encoding written out by hand, with the People descriptor's own
// codecs, and the two ways a trap is found.

import { paseo_individuality } from "@parity/product-sdk-descriptors/paseo-individuality";
import { unwrapOk } from "@parity/result";
import { Blake2256 } from "@polkadot-api/substrate-bindings";
import { getTypedCodecs } from "polkadot-api";
import { describe, expect, it } from "vitest";
import { connectedTo } from "./stack.fixture.js";
import { conversionNetwork } from "./stack.js";
import { TRAP_SCAN_MAX, findTrap, trapKey, trapScanSpan } from "./trap.js";

const CASH_ID = 50000413;
const NETWORK = unwrapOk(
    await conversionNetwork(connectedTo("0xa"), {
        chains: [
            { role: "AssetHub", genesisHash: "0xa", paraId: 1500 },
            { role: "People", genesisHash: "0xb", paraId: 1502 },
        ],
        assets: [{ role: "payment", chain: "AssetHub", pallet: "Assets", id: CASH_ID }],
        coinage: { chain: "People", instance: 0 },
    }),
);
const CODECS = await getTypedCodecs(paseo_individuality);
const CLAIMER_HEX = `0x${"07".repeat(32)}`;
const AMOUNT = 5_100_000n;
const key = (claimerHex: string, amount: bigint) => trapKey(CODECS, NETWORK, claimerHex, amount);

/** SCALE compact encoding of a small unsigned integer. */
function compact(n: bigint): number[] {
    if (n < 64n) return [Number(n) << 2];
    if (n < 16_384n) {
        const v = (Number(n) << 2) | 0b01;
        return [v & 0xff, v >> 8];
    }
    if (n < 1_073_741_824n) {
        const v = (Number(n) << 2) | 0b10;
        return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
    }
    throw new Error("the test only encodes small compacts");
}

const bytesOf = (hex: string) => Array.from(Buffer.from(hex.slice(2), "hex"));
const toHex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString("hex")}`;

/**
 * The pair pallet_xcm hashes, written out instruction by instruction: the claimer as a signed
 * account under the Polkadot network, then the CASH in a V5 asset list.
 */
function pairEncoding(): Uint8Array {
    const location = [
        0, // parents
        1, // Junctions::X1
        1, // Junction::AccountId32
        1, // Some(network)
        2, // NetworkId::Polkadot
        ...bytesOf(CLAIMER_HEX),
    ];
    const assets = [
        5, // VersionedAssets::V5
        ...compact(1n), // one asset
        1, // AssetId(Location): parents
        3, // Junctions::X3
        0, // Junction::Parachain
        ...compact(BigInt(NETWORK.assetHub.paraId)),
        4, // Junction::PalletInstance
        50,
        5, // Junction::GeneralIndex
        ...compact(BigInt(CASH_ID)),
        0, // Fungibility::Fungible
        ...compact(AMOUNT),
    ];
    return Uint8Array.from([...location, ...assets]);
}

describe("compact", () => {
    it("matches the SCALE reference vectors", () => {
        expect(compact(0n)).toEqual([0x00]);
        expect(compact(1n)).toEqual([0x04]);
        expect(compact(42n)).toEqual([0xa8]);
        expect(compact(69n)).toEqual([0x15, 0x01]);
        expect(compact(1_500n)).toEqual([0x71, 0x17]);
        expect(compact(65_535n)).toEqual([0xfe, 0xff, 0x03, 0x00]);
    });
});

describe("trapKey", () => {
    it("is the blake2_256 of the SCALE pair of the claimer and the V5 CASH, as pallet_xcm files it", () => {
        expect(key(CLAIMER_HEX, AMOUNT)).toBe(toHex(Blake2256(pairEncoding())));
    });

    it("changes with the amount and with the claimer", () => {
        const base = key(CLAIMER_HEX, AMOUNT);
        expect(key(CLAIMER_HEX, AMOUNT + 1n)).not.toBe(base);
        expect(key(`0x${"08".repeat(32)}`, AMOUNT)).not.toBe(base);
    });
});

/** A People api with a trap count per key and the events of its finalized block. */
function peopleApi(traps: Record<string, number>, events: unknown[] = []) {
    const reads: unknown[] = [];
    const api = {
        query: {
            PolkadotXcm: {
                AssetTraps: {
                    getEntries: async (options: unknown) => {
                        reads.push(["entries", options]);
                        return Object.entries(traps).map(([key, value]) => ({
                            keyArgs: [key],
                            value,
                        }));
                    },
                },
            },
            System: {
                Events: {
                    getValue: async (options: unknown) => {
                        reads.push(["events", options]);
                        return events;
                    },
                },
            },
        },
    };
    return { api: api as never, reads };
}

const EARMARK = 1_000n;

/** Looks for the trap of a program that sent `sent` and had to land `mustLand`, all of it by default. */
const find = (api: never, sent: bigint, span: bigint, mustLand = sent) =>
    findTrap({
        chain: { individuality: api },
        codecs: CODECS,
        network: NETWORK,
        claimerHex: CLAIMER_HEX,
        sent,
        span,
        mustLand,
    }).then(unwrapOk);

const trappedEvent = (origin: unknown, amount: bigint, hash: string) => ({
    phase: { type: "Finalization" },
    event: {
        type: "PolkadotXcm",
        value: {
            type: "AssetsTrapped",
            value: {
                hash,
                origin,
                assets: {
                    type: "V5",
                    value: [
                        {
                            id: NETWORK.cash.locationOnPeople,
                            fun: { type: "Fungible", value: amount },
                        },
                    ],
                },
            },
        },
    },
    topics: [],
});

const claimerOrigin = (hex: string) => ({
    parents: 0,
    interior: {
        type: "X1",
        value: { type: "AccountId32", value: { network: { type: "Polkadot" }, id: hex } },
    },
});

describe("trapScanSpan", () => {
    it("is twice the fee the dry run charged plus a little slack, capped, the slack alone without a figure", () => {
        expect(trapScanSpan(null)).toBe(100n);
        expect(trapScanSpan(0n)).toBe(100n);
        expect(trapScanSpan(59n)).toBe(218n);
        expect(trapScanSpan(10_000n)).toBe(20_100n);
        expect(trapScanSpan(1_000_000n)).toBe(TRAP_SCAN_MAX / 2n);
    });
});

describe("findTrap", () => {
    it("finds the trap under the key the amount sent gives, from one read of the traps at the finalized block", async () => {
        const hit = key(CLAIMER_HEX, AMOUNT);
        const { api, reads } = peopleApi({ [hit]: 1 });
        expect(await find(api, AMOUNT, EARMARK)).toEqual({ amount: AMOUNT, key: hit });
        expect(reads).toEqual([["entries", { at: "finalized" }]]);
    });

    it("finds a trap short of the amount sent by what People charged, down to the earmark, and not below", async () => {
        const charged = key(CLAIMER_HEX, AMOUNT - 37n);
        const { api } = peopleApi({ [charged]: 1, [`0x${"ee".repeat(32)}`]: 2 });
        expect(await find(api, AMOUNT, EARMARK)).toEqual({ amount: AMOUNT - 37n, key: charged });
        const atTheEdge = key(CLAIMER_HEX, AMOUNT - EARMARK);
        expect(await find(peopleApi({ [atTheEdge]: 1 }).api, AMOUNT, EARMARK)).toEqual({
            amount: AMOUNT - EARMARK,
            key: atTheEdge,
        });
        const below = key(CLAIMER_HEX, AMOUNT - EARMARK - 1n);
        expect(await find(peopleApi({ [below]: 1 }).api, AMOUNT, EARMARK)).toBeNull();
    });

    it("finds a trap above the figure too, when the pool filled more than the dry run saw", async () => {
        const above = key(CLAIMER_HEX, AMOUNT + 60n);
        expect(await find(peopleApi({ [above]: 1 }).api, AMOUNT, EARMARK)).toEqual({
            amount: AMOUNT + 60n,
            key: above,
        });
        const tooFar = key(CLAIMER_HEX, AMOUNT + EARMARK + 1n);
        expect(await find(peopleApi({ [tooFar]: 1 }).api, AMOUNT, EARMARK)).toBeNull();
    });

    // Each lookup hashes a key for every amount in the range, which a busy machine does not finish
    // in the default time.
    it("looks no further than half of TRAP_SCAN_MAX each way, whatever span it is given", async () => {
        const half = TRAP_SCAN_MAX / 2n;
        const far = key(CLAIMER_HEX, AMOUNT - half - 1n);
        expect(await find(peopleApi({ [far]: 1 }).api, AMOUNT, TRAP_SCAN_MAX * 10n)).toBeNull();
        const edge = key(CLAIMER_HEX, AMOUNT - half);
        expect(await find(peopleApi({ [edge]: 1 }).api, AMOUNT, TRAP_SCAN_MAX * 10n)).toEqual({
            amount: AMOUNT - half,
            key: edge,
        });
    }, 30_000);

    it("ignores a trap already claimed, whose count is zero", async () => {
        const claimed = key(CLAIMER_HEX, AMOUNT);
        expect(await find(peopleApi({ [claimed]: 0 }).api, AMOUNT, EARMARK)).toBeNull();
    });

    it("falls back to the finalized block's AssetsTrapped event filed under the claimer's key, which carries the exact amount", async () => {
        const hash = key(CLAIMER_HEX, AMOUNT - 7n);
        const { api, reads } = peopleApi({}, [
            trappedEvent(claimerOrigin(`0x${"09".repeat(32)}`), 1n, `0x${"cd".repeat(32)}`),
            trappedEvent(claimerOrigin(CLAIMER_HEX), AMOUNT - 7n, hash),
        ]);
        expect(await find(api, AMOUNT, EARMARK)).toEqual({ amount: AMOUNT - 7n, key: hash });
        expect(reads).toEqual([
            ["entries", { at: "finalized" }],
            ["events", { at: "finalized" }],
        ]);
    });

    // Any account can make People emit the event with another account as its origin.
    it("ignores an event that names the claimer as its origin and is filed under another key", async () => {
        const anothers = key(`0x${"09".repeat(32)}`, AMOUNT);
        const { api } = peopleApi({}, [
            trappedEvent(claimerOrigin(CLAIMER_HEX), AMOUNT, anothers),
            trappedEvent(claimerOrigin(CLAIMER_HEX), AMOUNT, key(CLAIMER_HEX, AMOUNT + 1n)),
        ]);
        expect(await find(api, AMOUNT, EARMARK)).toBeNull();
    });

    // Any account can trap CASH of its own under the claimer's key, for as little as a unit.
    it("ignores an event under the claimer's key that is short of what had to land by more than the span", async () => {
        const mustLand = AMOUNT - 100n;
        const short = mustLand - EARMARK - 1n;
        const forged = peopleApi({}, [
            trappedEvent(claimerOrigin(CLAIMER_HEX), 1n, key(CLAIMER_HEX, 1n)),
            trappedEvent(claimerOrigin(CLAIMER_HEX), short, key(CLAIMER_HEX, short)),
        ]);
        expect(await find(forged.api, AMOUNT, EARMARK, mustLand)).toBeNull();

        const atTheEdge = short + 1n;
        const real = peopleApi({}, [
            trappedEvent(claimerOrigin(CLAIMER_HEX), atTheEdge, key(CLAIMER_HEX, atTheEdge)),
        ]);
        expect(await find(real.api, AMOUNT, EARMARK, mustLand)).toEqual({
            amount: atTheEdge,
            key: key(CLAIMER_HEX, atTheEdge),
        });
    });

    it("finds an event far above the amount sent, past where the scan of the keys looks", async () => {
        const far = AMOUNT + TRAP_SCAN_MAX;
        const { api } = peopleApi({}, [
            trappedEvent(claimerOrigin(CLAIMER_HEX), far, key(CLAIMER_HEX, far)),
        ]);
        expect(await find(api, AMOUNT, EARMARK)).toEqual({
            amount: far,
            key: key(CLAIMER_HEX, far),
        });
    });

    it("matches the key whatever case the event prints its hash in", async () => {
        const hash = key(CLAIMER_HEX, AMOUNT);
        const { api } = peopleApi({}, [
            trappedEvent(
                claimerOrigin(CLAIMER_HEX),
                AMOUNT,
                hash.toUpperCase().replace("0X", "0x"),
            ),
        ]);
        expect(await find(api, AMOUNT, EARMARK)).toEqual({ amount: AMOUNT, key: hash });
    });

    it("finds nothing when neither the keys nor the events show a trap", async () => {
        const { api } = peopleApi({ [`0x${"ee".repeat(32)}`]: 1 }, [
            trappedEvent(claimerOrigin(`0x${"09".repeat(32)}`), AMOUNT, `0x${"cd".repeat(32)}`),
        ]);
        expect(await find(api, AMOUNT, EARMARK)).toBeNull();
    });
});
