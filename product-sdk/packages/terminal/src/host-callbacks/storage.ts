// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Core and product storage for the truapi core, as files under the terminal's
 * storage directory: `core/` holds the paired session and keys, `product/` the
 * product's `localStorage`, one directory per product.
 */
import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { ok, type Result } from "neverthrow";
import type { GenericError, HostLocalStorageChangeItem, ProductId } from "@parity/truapi";
import { encodeCoreStorageKey, type CoreStorageKey } from "@parity/truapi-host";
import type { WebWorkerHostCallbacks } from "@parity/truapi-host/node";
import { toHex } from "@polkadot-api/utils";

import { readStoredFile, removeStoredFile, storageFileName, writeStoredFile } from "./files.js";

type CoreStorage = WebWorkerHostCallbacks["coreStorage"];
type ProductStorage = WebWorkerHostCallbacks["productStorage"];

export function createFileCoreStorage(storageDir: string): CoreStorage {
    const dir = join(storageDir, "core");
    const name = (key: CoreStorageKey) => storageFileName(key.tag, encodeCoreStorageKey(key));
    return {
        readCoreStorage: (key) => readStoredFile(dir, name(key)),
        writeCoreStorage: (key, value) => writeStoredFile(dir, name(key), value),
        clearCoreStorage: (key) => removeStoredFile(dir, name(key)),
    };
}

/** Starts every key the core hands the host: `<format><UTF-8 length of the id>:<id>:<rest>`. */
const SCOPED_KEY_FORMAT = "truapi:product-storage:v2:";
/** The format before truapi 0.35, which kept one value for every wallet. */
const UNSCOPED_KEY_FORMAT = "truapi:product-storage:v1:";

const utf8 = new TextEncoder();

/** The id's UTF-8 length keeps one product's prefix from matching an id that merely starts with it. */
function ownerPrefix(format: string, productId: string): string {
    return `${format}${utf8.encode(productId).length}:${productId}:`;
}

/** The parts of a key in the core's format, or `undefined` for any other key. */
export function parseProductKey(
    key: string,
): { scoped: boolean; productId: string; rest: string } | undefined {
    const format = [SCOPED_KEY_FORMAT, UNSCOPED_KEY_FORMAT].find((start) => key.startsWith(start));
    const length = format && /^(\d+):/.exec(key.slice(format.length));
    if (!format || !length) return undefined;
    const owned = utf8.encode(key.slice(format.length + length[0].length));
    const productId = new TextDecoder().decode(owned.subarray(0, Number(length[1])));
    const prefix = ownerPrefix(format, productId);
    if (!key.startsWith(prefix)) return undefined;
    return { scoped: format === SCOPED_KEY_FORMAT, productId, rest: key.slice(prefix.length) };
}

/** A SCALE-encoded `ProductStorageScope` as keys spell it, or `undefined` for one not known here. */
function decodeScope(stored: Uint8Array | undefined): string | undefined {
    if (stored?.length === 1 && stored[0] === 0) return "anonymous";
    if (stored?.length === 33 && stored[0] === 1) return toHex(stored.subarray(1)).slice(2);
    return undefined;
}

/** A scoped value's file holds its key too, since `keys` lists them and the file name is a hash. */
function encodeEntry(key: string, value: Uint8Array): Uint8Array {
    const keyBytes = utf8.encode(key);
    const entry = new Uint8Array(4 + keyBytes.length + value.length);
    new DataView(entry.buffer).setUint32(0, keyBytes.length);
    entry.set(keyBytes, 4);
    entry.set(value, 4 + keyBytes.length);
    return entry;
}

function decodeEntry(entry: Uint8Array): { key: string; value: Uint8Array } {
    const end = 4 + new DataView(entry.buffer, entry.byteOffset).getUint32(0);
    return { key: new TextDecoder().decode(entry.subarray(4, end)), value: entry.slice(end) };
}

/** Left in a product's directory by `clearProduct`: its flat values are no longer read. */
const CLEARED_MARKER = "cleared";

const SCOPED_FILE = /^value-[0-9a-f]+\.bin$/;
const UNSCOPED_FILE = /^item-[0-9a-f]+\.bin$/;

async function listFiles(dir: string, name: RegExp): Promise<string[]> {
    const entries = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
    });
    return entries.filter((entry) => name.test(entry));
}

/**
 * Product values live in one directory per product, which `clearProduct`
 * empties. Since truapi 0.35 each wallet, and the signed-out state, has its own
 * value for a key: the scope the key names.
 *
 * Terminals before that kept one unscoped value per key, in a file named by a
 * hash of the key. The core moves the unscoped values it can list into the
 * scope it records as their owner, but these files don't say their key. So
 * they are read, only for that owner, where a scoped value is missing, and are
 * removed on their key's next write or clear.
 *
 * Terminals before truapi 0.32.0 kept them flat in `product/`, where a file
 * does not name its product either. `clearProduct` leaves those, and marks the
 * product so it never reads them again.
 */
export function createFileProductStorage(storageDir: string): ProductStorage {
    const dir = join(storageDir, "product");
    const coreStorage = createFileCoreStorage(storageDir);
    // Named by the unscoped prefix, so a product keeps the directory it had.
    const productDir = (productId: string) => {
        const prefix = ownerPrefix(UNSCOPED_KEY_FORMAT, productId);
        return join(dir, `owner-${createHash("sha256").update(prefix).digest("hex").slice(0, 32)}`);
    };
    const watchers = new Map<string, Set<(value: Uint8Array | undefined) => void>>();
    const changed = (key: string, value: Uint8Array | undefined) => {
        for (const notify of watchers.get(key) ?? []) notify(value);
    };

    const unscoped = {
        name: (key: string) => storageFileName("item", key),
        async read(key: string) {
            const parsed = parseProductKey(key);
            if (!parsed) return readStoredFile(dir, unscoped.name(key));
            const owned = productDir(parsed.productId);
            const value = await readStoredFile(owned, unscoped.name(key));
            if (value !== undefined) return value;
            if ((await readStoredFile(owned, CLEARED_MARKER)) !== undefined) return undefined;
            return readStoredFile(dir, unscoped.name(key));
        },
        async clear(key: string) {
            const parsed = parseProductKey(key);
            // Flat copy first, so a read mid-clear cannot fall back to it.
            await removeStoredFile(dir, unscoped.name(key));
            if (parsed) await removeStoredFile(productDir(parsed.productId), unscoped.name(key));
        },
        async exist(productId: string) {
            const owned = productDir(productId);
            if ((await listFiles(owned, UNSCOPED_FILE)).length > 0) return true;
            if ((await readStoredFile(owned, CLEARED_MARKER)) !== undefined) return false;
            // A flat file does not name its product, so any may be this one's.
            return (await listFiles(dir, UNSCOPED_FILE)).length > 0;
        },
    };

    /** The unscoped key whose value a scoped key takes over, if its scope is their owner. */
    const inherited = async (key: string): Promise<string | undefined> => {
        const parsed = parseProductKey(key);
        if (!parsed?.scoped) return undefined;
        const owner = decodeScope(
            await coreStorage.readCoreStorage({ tag: "UnscopedProductStorageOwner" }),
        );
        if (owner === undefined || !parsed.rest.startsWith(`${owner}:`)) return undefined;
        const local = parsed.rest.slice(owner.length + 1);
        // `keys` lists this one, so the core moves it. Were it read here, the core
        // would take it for a scoped value already there, and only clear the old.
        if (local === "") return undefined;
        return ownerPrefix(UNSCOPED_KEY_FORMAT, parsed.productId) + local;
    };

    const scopedFile = (key: string) => {
        const parsed = parseProductKey(key);
        if (!parsed?.scoped) return undefined;
        return [productDir(parsed.productId), storageFileName("value", key)] as const;
    };
    const readScoped = async (file: readonly [string, string]) => {
        const entry = await readStoredFile(...file);
        return entry && decodeEntry(entry).value;
    };
    const read = async (key: string) => {
        const file = scopedFile(key);
        if (!file) return unscoped.read(key);
        const value = await readScoped(file);
        if (value !== undefined) return value;
        const old = await inherited(key);
        if (old === undefined) return undefined;
        // A first write may replace the unscoped file between the reads.
        return (await unscoped.read(old)) ?? readScoped(file);
    };

    return {
        read,
        async write(key, value) {
            const file = scopedFile(key);
            // The core writes scoped keys only.
            if (!file) throw new Error(`not a product storage key: ${key}`);
            await writeStoredFile(...file, encodeEntry(key, value));
            const old = await inherited(key);
            if (old !== undefined) await unscoped.clear(old);
            changed(key, value);
        },
        async clear(key) {
            const file = scopedFile(key);
            // Unscoped copy first, so a read mid-clear cannot fall back to it.
            const old = file ? await inherited(key) : key;
            if (old !== undefined) await unscoped.clear(old);
            if (file) await removeStoredFile(...file);
            changed(key, undefined);
        },
        async keys(prefix) {
            const parsed = parseProductKey(prefix);
            if (!parsed) return [];
            if (!parsed.scoped) {
                // Their keys are unknown, but the core records who owns them only
                // when it is given one. This one, of the empty name, may exist.
                return parsed.rest === "" && (await unscoped.exist(parsed.productId))
                    ? [prefix]
                    : [];
            }
            const owned = productDir(parsed.productId);
            const entries = await Promise.all(
                (await listFiles(owned, SCOPED_FILE)).map((file) => readStoredFile(owned, file)),
            );
            return entries
                .flatMap((entry) => (entry ? [decodeEntry(entry).key] : []))
                .filter((key) => key.startsWith(prefix));
        },
        async clearProduct(productId) {
            const owned = productDir(productId);
            // Marker first, so a read mid-clear cannot fall back to a flat value.
            await writeStoredFile(owned, CLEARED_MARKER, new Uint8Array());
            // Only finished values: a `.partial` belongs to a write in flight.
            // Unscoped ones first, so a read mid-clear cannot fall back to one.
            for (const kind of [UNSCOPED_FILE, SCOPED_FILE]) {
                for (const file of await listFiles(owned, kind)) {
                    await removeStoredFile(owned, file);
                }
            }
            const prefix = ownerPrefix(SCOPED_KEY_FORMAT, productId);
            for (const key of [...watchers.keys()]) {
                if (key.startsWith(prefix)) changed(key, undefined);
            }
        },
        subscribeStorage(key) {
            return {
                [Symbol.asyncIterator]() {
                    // The core reads the first item as the current value, then each change.
                    const pending: Promise<Uint8Array | undefined>[] = [read(key)];
                    let wake: (() => void) | undefined;
                    let closed = false;
                    const notify = (value: Uint8Array | undefined) => {
                        pending.push(Promise.resolve(value));
                        wake?.();
                    };
                    const keyWatchers = watchers.get(key) ?? new Set();
                    watchers.set(key, keyWatchers.add(notify));
                    const close = () => {
                        closed = true;
                        keyWatchers.delete(notify);
                        if (keyWatchers.size === 0) watchers.delete(key);
                        wake?.();
                    };
                    const done = { value: undefined, done: true } as const;
                    return {
                        async next(): Promise<
                            IteratorResult<Result<HostLocalStorageChangeItem, GenericError>>
                        > {
                            while (pending.length === 0 && !closed) {
                                await new Promise<void>((resolve) => {
                                    wake = resolve;
                                });
                            }
                            if (closed) return done;
                            const value = await pending.shift();
                            return {
                                value: ok({ value: value && (toHex(value) as `0x${string}`) }),
                                done: false,
                            };
                        },
                        async return() {
                            close();
                            return done;
                        },
                    };
                },
            };
        },
    };
}

if (import.meta.vitest) {
    const { describe, test, expect, beforeEach, afterEach } = import.meta.vitest;
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");

    let dir: string;
    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "terminal-storage-"));
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    describe("createFileCoreStorage", () => {
        // A restart must find the session the previous run stored.
        test("a fresh instance reads what an earlier one wrote", async () => {
            const key: CoreStorageKey = { tag: "AuthSession" };
            await createFileCoreStorage(dir).writeCoreStorage(key, new Uint8Array([7]));
            expect(await createFileCoreStorage(dir).readCoreStorage(key)).toEqual(
                new Uint8Array([7]),
            );
        });
    });

    describe("createFileProductStorage", () => {
        const WALLET = "ab".repeat(32);
        const OTHER = "cd".repeat(32);
        const scoped = (productId: string, scope: string, local: string) =>
            `${ownerPrefix(SCOPED_KEY_FORMAT, productId)}${scope}:${local}`;
        const unscoped = (productId: string, local: string) =>
            `${ownerPrefix(UNSCOPED_KEY_FORMAT, productId)}${local}`;
        const bytes = (...values: number[]) => new Uint8Array(values);
        const flatDir = () => join(dir, "product");
        /** The files terminals wrote before truapi 0.35, and before 0.32.0. */
        const writeOwned = (productId: string, local: string, value: Uint8Array) => {
            const owner = createHash("sha256").update(unscoped(productId, "")).digest("hex");
            const name = storageFileName("item", unscoped(productId, local));
            return writeStoredFile(join(flatDir(), `owner-${owner.slice(0, 32)}`), name, value);
        };
        const writeFlat = (productId: string, local: string, value: Uint8Array) =>
            writeStoredFile(flatDir(), storageFileName("item", unscoped(productId, local)), value);
        const setOwner = (scope: Uint8Array) =>
            createFileCoreStorage(dir).writeCoreStorage(
                { tag: "UnscopedProductStorageOwner" },
                scope,
            );
        const walletScope = new Uint8Array([1, ...new Uint8Array(32).fill(0xab)]);

        test("a subscription sees the current value, then each write and clear", async () => {
            const storage = createFileProductStorage(dir);
            const theme = scoped("app.dot", WALLET, "theme");
            await storage.write(theme, bytes(1));
            const items = storage.subscribeStorage(theme)[Symbol.asyncIterator]();
            const first = await items.next();
            await storage.write(theme, bytes(2));
            const second = await items.next();
            await storage.clear(theme);
            const third = await items.next();
            await items.return?.();
            expect([first, second, third].map((item) => item.value?._unsafeUnwrap())).toEqual([
                { value: "0x01" },
                { value: "0x02" },
                { value: undefined },
            ]);
        });

        test("keeps each wallet's values apart and lists them by prefix after a restart", async () => {
            const keys = [
                scoped("app.dot", WALLET, "é:a"),
                scoped("app.dot", OTHER, "é:a"),
                scoped("app.dot", "anonymous", ""),
            ];
            const storage = createFileProductStorage(dir);
            for (const [i, key] of keys.entries()) await storage.write(key, bytes(i));
            await storage.write(scoped("app.dot.x", WALLET, "a"), bytes(9));

            const restarted = createFileProductStorage(dir);
            expect(await Promise.all(keys.map((key) => restarted.read(key)))).toEqual([
                bytes(0),
                bytes(1),
                bytes(2),
            ]);
            const all = ownerPrefix(SCOPED_KEY_FORMAT, "app.dot");
            expect((await restarted.keys(all)).sort()).toEqual([...keys].sort());
            expect(await restarted.keys(scoped("app.dot", OTHER, ""))).toEqual([keys[1]]);
            expect(await restarted.keys(ownerPrefix(SCOPED_KEY_FORMAT, "none.dot"))).toEqual([]);
        });

        // truapi 0.32.0 clears a product's storage when it clears the product's state.
        test("clearProduct removes every wallet's values, tells subscribers, keeps another product's", async () => {
            const storage = createFileProductStorage(dir);
            const [mine, theirs, other] = [
                scoped("app.dot", WALLET, "a"),
                scoped("app.dot", OTHER, "a"),
                scoped("other.dot", WALLET, "a"),
            ];
            for (const key of [mine, theirs, other]) await storage.write(key, bytes(1));
            await writeOwned("app.dot", "old", bytes(2));
            await setOwner(walletScope);
            const items = storage.subscribeStorage(mine)[Symbol.asyncIterator]();
            await items.next();
            await storage.clearProduct("app.dot" as ProductId);
            expect((await items.next()).value?._unsafeUnwrap()).toEqual({ value: undefined });
            await items.return?.();
            expect([
                await storage.read(mine),
                await storage.read(theirs),
                await storage.read(scoped("app.dot", WALLET, "old")),
                await storage.read(other),
            ]).toEqual([undefined, undefined, undefined, bytes(1)]);
        });

        // A write in flight keeps its temporary file until it renames it into place.
        test("clearProduct leaves another call's half-written file alone", async () => {
            const storage = createFileProductStorage(dir);
            await storage.write(scoped("app.dot", WALLET, "a"), bytes(1));
            const [owner] = await readdir(flatDir());
            const partial = "value-0.bin.1234.partial";
            await writeStoredFile(join(flatDir(), String(owner)), partial, bytes(2));
            await storage.clearProduct("app.dot" as ProductId);
            expect(await readdir(join(flatDir(), String(owner)))).toContain(partial);
        });

        test.each([
            ["in the product's directory", writeOwned],
            ["flat", writeFlat],
        ])(
            "a value stored before truapi 0.35 %s goes to the owner the core recorded",
            async (_, writeOld) => {
                await writeOld("app.dot", "theme", bytes(9));
                await writeOld("app.dot", "lang", bytes(8));
                const storage = createFileProductStorage(dir);
                const mine = scoped("app.dot", WALLET, "theme");
                const theirs = scoped("app.dot", OTHER, "theme");
                // The core records an owner once `keys` gives it something to move.
                const prefix = ownerPrefix(UNSCOPED_KEY_FORMAT, "app.dot");
                expect(await storage.keys(prefix)).toEqual([prefix]);
                expect([await storage.read(prefix), await storage.read(mine)]).toEqual([
                    undefined,
                    undefined,
                ]);
                await storage.clear(prefix);
                await setOwner(walletScope);
                expect([await storage.read(mine), await storage.read(theirs)]).toEqual([
                    bytes(9),
                    undefined,
                ]);

                // Another wallet's write and clear leave it; the owner's replace it.
                await storage.write(theirs, bytes(1));
                await storage.clear(theirs);
                expect(await storage.read(mine)).toEqual(bytes(9));
                await storage.write(mine, bytes(10));
                await storage.clear(mine);
                expect(await storage.read(mine)).toBeUndefined();
                const lang = scoped("app.dot", WALLET, "lang");
                expect(await storage.read(lang)).toEqual(bytes(8));
                await storage.clear(lang);
                expect(await storage.read(lang)).toBeUndefined();
                expect(await storage.keys(prefix)).toEqual([]);
            },
        );

        test("a value stored while signed out before truapi 0.35 stays with the signed-out state", async () => {
            await writeOwned("app.dot", "theme", bytes(9));
            await setOwner(bytes(0));
            const storage = createFileProductStorage(dir);
            expect(await storage.read(scoped("app.dot", "anonymous", "theme"))).toEqual(bytes(9));
            expect(await storage.read(scoped("app.dot", WALLET, "theme"))).toBeUndefined();
        });

        test("clearProduct hides a flat value, and keeps another product's", async () => {
            await writeFlat("app.dot", "theme", bytes(1));
            await writeFlat("other.dot", "theme", bytes(2));
            await setOwner(walletScope);
            const storage = createFileProductStorage(dir);
            await storage.clearProduct("app.dot" as ProductId);
            expect(await storage.read(scoped("app.dot", WALLET, "theme"))).toBeUndefined();
            expect(await storage.keys(ownerPrefix(UNSCOPED_KEY_FORMAT, "app.dot"))).toEqual([]);
            expect(await storage.read(scoped("other.dot", WALLET, "theme"))).toEqual(bytes(2));
        });
    });

    test("parseProductKey reads the core's length-prefixed owner, in UTF-8 bytes", () => {
        expect(ownerPrefix(SCOPED_KEY_FORMAT, "é.dot")).toBe("truapi:product-storage:v2:6:é.dot:");
        expect(parseProductKey("truapi:product-storage:v2:6:é.dot:anonymous:k")).toEqual({
            scoped: true,
            productId: "é.dot",
            rest: "anonymous:k",
        });
        // An id containing ':' is read by its length, never as a shorter id.
        expect(parseProductKey("truapi:product-storage:v1:9:app.dot:x:k")).toEqual({
            scoped: false,
            productId: "app.dot:x",
            rest: "k",
        });
        for (const bad of [
            "theme",
            "truapi:product-storage:v2:99:a:k",
            "truapi:product-storage:v1:x:a:k",
            "truapi:product-storage:v3:1:a:k",
        ]) {
            expect(parseProductKey(bad)).toBeUndefined();
        }
    });
}
