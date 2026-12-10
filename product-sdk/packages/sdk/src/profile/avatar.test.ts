// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
//
// The avatar fetch through the fake host's preimage domain, keyed by the
// blake2b-256 digest the CID carries.
import { blake2b256, bytesToHex } from "@parity/product-sdk-crypto";
import {
    HostTimeoutError,
    getPreimageManager,
    type PreimageManager,
} from "@parity/product-sdk-host";
import { createFakeHost } from "@parity/product-sdk-host/testing";
import { artworkAddress } from "@parity/product-sdk-nfts";
import { afterEach, describe, expect, test } from "vitest";
import { loadAvatar, profileAvatar, submitAvatar } from "./avatar.js";
import { PROFILE_AVATAR_MAX_BYTES, type ProfileAvatarFormat } from "./types.js";

const digestOf = (bytes: Uint8Array) => `0x${bytesToHex(blake2b256(bytes))}` as const;
/** The raw/blake2b-256 CID of `bytes`, built the way the catalogue builds one from a digest. */
const cidOf = (bytes: Uint8Array) =>
    artworkAddress({ hex: digestOf(bytes), text: null })?.cid as string;

/** The 12-byte header the format is read from, for an image of each format. */
const HEADERS: Record<ProfileAvatarFormat, Uint8Array> = {
    png: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
    jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]),
    webp: Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]),
    gif: Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]),
};
/** SVG, which no host draws as an avatar. */
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

const BYTES = HEADERS.webp;
const DIGEST = digestOf(BYTES);
const CID = cidOf(BYTES);

let dispose: (() => void) | null = null;

async function managerWith(preimages: Record<string, Uint8Array>): Promise<PreimageManager> {
    const host = createFakeHost({ preimages });
    dispose = () => host.dispose();
    const manager = await getPreimageManager();
    if (manager === null) throw new Error("the fake host exposes no preimage manager");
    return manager;
}

afterEach(() => {
    dispose?.();
    dispose = null;
});

/** An `ok` answer that carries no bytes. */
const answer = (tag: "Missing" | "Mismatch" | "TooLarge" | "Rejected" | "Unreadable") => ({
    ok: true,
    value: { tag },
});

/** The avatar a `Loaded` answer carries, or `null` for any other answer. */
const loadedOf = (result: Awaited<ReturnType<typeof loadAvatar>>) =>
    result.ok && result.value.tag === "Loaded" ? result.value.avatar : null;

/** Whether `message` is the message of `error` or of a cause under it. */
function hasCause(error: unknown, message: string): boolean {
    for (let e = error; e instanceof Error; e = e.cause) if (e.message === message) return true;
    return false;
}

describe("loadAvatar", () => {
    test("returns bytes that hash to the CID, with the declared MIME type", async () => {
        const manager = await managerWith({ [DIGEST]: BYTES });
        const loaded = await loadAvatar({ cid: CID, format: "webp" }, manager);
        expect(loaded).toEqual({
            ok: true,
            value: {
                tag: "Loaded",
                avatar: { cid: CID, format: "webp", mimeType: "image/webp", bytes: BYTES },
            },
        });
    });

    test("maps each format to its MIME type", async () => {
        const manager = await managerWith(
            Object.fromEntries(Object.values(HEADERS).map((bytes) => [digestOf(bytes), bytes])),
        );
        const mimeOf = async (format: ProfileAvatarFormat) =>
            loadedOf(await loadAvatar({ cid: cidOf(HEADERS[format]), format }, manager))?.mimeType;
        expect(await mimeOf("png")).toBe("image/png");
        expect(await mimeOf("jpeg")).toBe("image/jpeg");
        expect(await mimeOf("webp")).toBe("image/webp");
        expect(await mimeOf("gif")).toBe("image/gif");
    });

    test("bytes in a format other than the declared one are Rejected, as every host rejects them", async () => {
        const manager = await managerWith({ [DIGEST]: BYTES });
        expect(await loadAvatar({ cid: CID, format: "png" }, manager)).toEqual(answer("Rejected"));
    });

    test("bytes that are no PNG, JPEG, WebP or GIF image are Rejected, though they hash to the CID", async () => {
        const manager = await managerWith({ [digestOf(SVG)]: SVG });
        expect(await loadAvatar({ cid: cidOf(SVG), format: "png" }, manager)).toEqual(
            answer("Rejected"),
        );
    });

    test("bytes the host does not have are Missing this time", async () => {
        const manager = await managerWith({});
        expect(await loadAvatar({ cid: CID, format: "webp" }, manager, { timeoutMs: 20 })).toEqual(
            answer("Missing"),
        );
    });

    test("bytes over the RFC's bound are TooLarge, even when they hash to the CID", async () => {
        const big = new Uint8Array(PROFILE_AVATAR_MAX_BYTES + 1).fill(0x42);
        big.set(BYTES);
        const digest = `0x${bytesToHex(blake2b256(big))}` as const;
        const cid = artworkAddress({ hex: digest, text: null })?.cid as string;
        const manager = await managerWith({ [digest]: big });
        expect(await loadAvatar({ cid, format: "webp" }, manager)).toEqual(answer("TooLarge"));
        // One byte fewer is within the bound and comes back.
        const fits = big.subarray(0, PROFILE_AVATAR_MAX_BYTES);
        const fitsDigest = `0x${bytesToHex(blake2b256(fits))}` as const;
        const fitsCid = artworkAddress({ hex: fitsDigest, text: null })?.cid as string;
        dispose?.();
        const manager2 = await managerWith({ [fitsDigest]: fits });
        const fitted = loadedOf(await loadAvatar({ cid: fitsCid, format: "webp" }, manager2));
        expect(fitted?.bytes).toHaveLength(PROFILE_AVATAR_MAX_BYTES);
    });

    test("bytes that do not hash to the CID are a Mismatch", async () => {
        const manager = await managerWith({ [DIGEST]: new Uint8Array([9, 9, 9]) });
        expect(await loadAvatar({ cid: CID, format: "webp" }, manager)).toEqual(answer("Mismatch"));
    });

    test("a host that throws is a Host error with the cause, and its deadline a Timeout", async () => {
        const throwing = (cause: Error): PreimageManager => ({
            lookup: () => {
                throw cause;
            },
            submit: async () => "0x00",
        });
        const refused = await loadAvatar(
            { cid: CID, format: "webp" },
            throwing(new Error("link closed")),
        );
        expect(refused.ok ? null : refused.error.reason).toBe("Host");
        expect(refused.ok ? null : hasCause(refused.error, "link closed")).toBe(true);
        const late = await loadAvatar(
            { cid: CID, format: "webp" },
            throwing(
                new HostTimeoutError(
                    "preimage lookup",
                    Object.assign(new Error("RequestTimeoutError"), { timeoutMs: 30_000 }),
                ),
            ),
        );
        expect(late.ok ? null : late.error.reason).toBe("Timeout");
    });

    test("an abort is Aborted, before the lookup or during it, and never Missing", async () => {
        const manager = await managerWith({});
        const before = new AbortController();
        before.abort();
        const early = await loadAvatar({ cid: CID, format: "webp" }, manager, {
            signal: before.signal,
        });
        expect(early.ok ? null : early.error.reason).toBe("Aborted");

        const during = new AbortController();
        const pending = loadAvatar({ cid: CID, format: "webp" }, manager, {
            signal: during.signal,
        });
        during.abort();
        const midway = await pending;
        expect(midway.ok ? null : midway.error.reason).toBe("Aborted");
    });

    test("a CID that is not a Bulletin preimage CID is Unreadable, and the host is not asked", async () => {
        let asked = 0;
        const manager: PreimageManager = {
            lookup: () => {
                asked++;
                return { unsubscribe: () => {}, onInterrupt: () => () => {} };
            },
            submit: async () => "0x00",
        };
        // dag-pb, sha2-256: a CID of a UnixFS node, not of the bytes themselves.
        const dagPb = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
        expect(await loadAvatar({ cid: dagPb, format: "png" }, manager)).toEqual(
            answer("Unreadable"),
        );
        expect(
            await loadAvatar(
                { cid: "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG", format: "png" },
                manager,
            ),
        ).toEqual(answer("Unreadable"));
        expect(await loadAvatar({ cid: "", format: "png" }, manager)).toEqual(answer("Unreadable"));
        expect(asked).toBe(0);
    });
});

/**
 * A hand-rolled manager rather than the fake host's: that one keys preimages
 * by a cheap hash, and `submitAvatar` holds the host to the real digest.
 */
function managerThatAnswers(answer: (bytes: Uint8Array) => Promise<`0x${string}`>) {
    const submitted: Uint8Array[] = [];
    const manager: PreimageManager = {
        lookup: () => ({ unsubscribe() {}, onInterrupt: () => () => {} }),
        submit: async (bytes) => {
            submitted.push(bytes);
            return answer(bytes);
        },
    };
    return { manager, submitted };
}

describe("submitAvatar", () => {
    test("stores the bytes, and is satisfied by a host that keys them by their digest", async () => {
        const { manager, submitted } = managerThatAnswers(async (bytes) => digestOf(bytes));
        expect(await submitAvatar(BYTES, manager)).toEqual({ ok: true, value: undefined });
        expect(submitted).toEqual([BYTES]);
    });

    test("refuses bytes over the bound before asking the host", async () => {
        const { manager, submitted } = managerThatAnswers(async (bytes) => digestOf(bytes));
        const big = new Uint8Array(PROFILE_AVATAR_MAX_BYTES + 1);
        big.set(BYTES);
        const r = await submitAvatar(big, manager);
        expect(r.ok ? null : r.error.reason).toBe("TooLarge");
        expect(submitted).toHaveLength(0);
    });

    test("a host that does not store the bytes is a Host error with the cause", async () => {
        const { manager } = managerThatAnswers(async () => {
            throw new Error("allowance refused");
        });
        const r = await submitAvatar(BYTES, manager);
        expect(r.ok ? null : r.error.reason).toBe("Host");
        expect(r.ok ? null : (r.error.cause as Error).message).toBe("allowance refused");
    });

    test("a host that ran out of time is Timeout, not Host: the bytes may still be stored", async () => {
        const deadline = new HostTimeoutError(
            "preimage submit",
            Object.assign(new Error("RequestTimeoutError"), { timeoutMs: 30_000 }),
        );
        const direct = managerThatAnswers(async () => {
            throw deadline;
        });
        const r = await submitAvatar(BYTES, direct.manager);
        expect(r.ok ? null : r.error.reason).toBe("Timeout");
        expect(r.ok ? null : r.error.cause).toBe(deadline);
        // Wrapped by whatever sits between the product and the host, it is still the deadline.
        const wrapped = managerThatAnswers(async () => {
            throw new Error("upload failed", { cause: deadline });
        });
        const w = await submitAvatar(BYTES, wrapped.manager);
        expect(w.ok ? null : w.error.reason).toBe("Timeout");
    });

    test("a key that is not the digest of the bytes is a Host error, never a CID", async () => {
        const { manager } = managerThatAnswers(async () => `0x${"00".repeat(32)}`);
        const r = await submitAvatar(BYTES, manager);
        expect(r.ok ? null : r.error.reason).toBe("Host");
    });

    test("a key that is not a string is a Host error, not a throw", async () => {
        const { manager } = managerThatAnswers(async () => undefined as unknown as `0x${string}`);
        const r = await submitAvatar(BYTES, manager);
        expect(r.ok ? null : r.error.reason).toBe("Host");
    });

    test("the key comparison ignores hex casing", async () => {
        const { manager } = managerThatAnswers(
            async (bytes) => digestOf(bytes).toUpperCase().replace("0X", "0x") as `0x${string}`,
        );
        expect((await submitAvatar(BYTES, manager)).ok).toBe(true);
    });
});

describe("profileAvatar", () => {
    test("is the entry for the bytes: their digest as a Bulletin CID, and the format their header names", () => {
        for (const [format, bytes] of Object.entries(HEADERS)) {
            expect(profileAvatar(bytes)).toEqual({
                ok: true,
                value: { cid: cidOf(bytes), format },
            });
        }
    });

    test("refuses bytes that are no PNG, JPEG, WebP or GIF image, as every host would", () => {
        // A signature alone is not enough: the core reads a 12-byte header.
        for (const bytes of [SVG, HEADERS.png.subarray(0, 11), new Uint8Array()]) {
            const r = profileAvatar(bytes);
            expect(r.ok ? null : r.error.reason).toBe("InvalidEntry");
        }
    });

    test("refuses bytes over the bound, as every reader would", () => {
        const big = new Uint8Array(PROFILE_AVATAR_MAX_BYTES + 1);
        big.set(BYTES);
        const r = profileAvatar(big);
        expect(r.ok ? null : r.error.reason).toBe("TooLarge");
    });

    test("names the digest submitAvatar holds the host to, so the record is written before the upload", async () => {
        const { manager, submitted } = managerThatAnswers(async (bytes) => digestOf(bytes));
        const avatar = profileAvatar(BYTES);
        expect((await submitAvatar(BYTES, manager)).ok).toBe(true);
        const stored = artworkAddress({ hex: digestOf(submitted[0] as Uint8Array), text: null });
        expect(avatar.ok && avatar.value.cid).toBe(stored?.cid);
    });
});
