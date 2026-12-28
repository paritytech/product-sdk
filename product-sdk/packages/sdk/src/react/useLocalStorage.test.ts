// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { App } from "../core/types.js";
import { createFakeApp } from "../testing.js";
import { ProductSDKContext } from "./context.js";
import { useLocalStorage, useLocalStorageString } from "./useLocalStorage.js";

interface Call {
    key: string;
    resolve: (value?: unknown) => Promise<void>;
    reject: (error: unknown) => Promise<void>;
}

/** A store whose calls each wait until the test settles them. */
function pendingStore() {
    const reads: Call[] = [];
    const writes: Call[] = [];
    const pend = (calls: Call[]) => (key: string) =>
        new Promise<unknown>((resolve, reject) => {
            calls.push({
                key,
                resolve: (value) => act(async () => resolve(value)),
                reject: (error) => act(async () => reject(error)),
            });
        });
    const read = pend(reads);
    const write = pend(writes);
    const localStorage = { get: read, getJSON: read, set: write, setJSON: write };
    return { app: { localStorage } as unknown as App, localStorage, reads, writes };
}

/** A {@link pendingStore} that can be subscribed to, with updates the test sends. */
function watchedStore() {
    const { localStorage, reads, writes } = pendingStore();
    const watchers = new Map<string, (text: string | null) => void>();
    const subscribe = (key: string, onValue: (text: string | null) => void) => {
        watchers.set(key, onValue);
        return () => void watchers.delete(key);
    };
    return {
        app: { localStorage: { ...localStorage, subscribe } } as unknown as App,
        reads,
        writes,
        watched: () => [...watchers.keys()],
        update: (text: string | null, key = "a") =>
            act(async () => {
                // As a host message does, it arrives where this React root doesn't batch.
                await Promise.resolve();
                watchers.get(key)?.(text);
            }),
    };
}

let mounted: ReactTestRenderer | undefined;

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
    await act(async () => mounted?.unmount());
    mounted = undefined;
    vi.unstubAllGlobals();
});

describe.each([
    ["useLocalStorage", useLocalStorage<string>],
    ["useLocalStorageString", useLocalStorageString],
])("%s", (_name, useHook) => {
    async function mount() {
        const { app, reads, writes } = pendingStore();
        let result!: ReturnType<typeof useHook>;
        function Probe({ storageKey, fallback }: { storageKey: string; fallback: string }) {
            result = useHook(storageKey, fallback);
            return null;
        }
        const tree = (storageKey: string, fallback = "default") =>
            createElement(
                ProductSDKContext.Provider,
                { value: app },
                createElement(Probe, { storageKey, fallback }),
            );
        await act(async () => {
            mounted = create(tree("a"));
        });
        return {
            reads,
            writes,
            shown: () => ({ value: result[0], ...result[2] }),
            setter: () => result[1],
            setKey: (storageKey: string, fallback?: string) =>
                act(async () => mounted?.update(tree(storageKey, fallback))),
            /** Call the setter, and return how its promise settles. */
            write: async (value: string) => {
                const settled = vi.fn();
                await act(async () => {
                    result[1](value).then(
                        () => settled("resolved"),
                        (e) => settled(e),
                    );
                });
                return settled;
            },
        };
    }

    const readError = new Error("read failed");
    const writeError = new Error("write failed");

    test("shows the stored value, or the default when the key is missing", async () => {
        const hook = await mount();
        expect(hook.shown()).toEqual({ value: null, loading: true, error: null });
        await hook.reads[0].resolve("stored");
        expect(hook.shown()).toEqual({ value: "stored", loading: false, error: null });
        await hook.setKey("b");
        await hook.reads[1].resolve(null);
        expect(hook.shown()).toEqual({ value: "default", loading: false, error: null });
    });

    test("a failed read shows the default and the error", async () => {
        const hook = await mount();
        await hook.reads[0].reject(readError);
        expect(hook.shown()).toEqual({ value: "default", loading: false, error: readError });
    });

    test("a failed write keeps the value, sets the error and rejects", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        const settled = await hook.write("new");
        await hook.writes[0].reject(writeError);
        expect(settled).toHaveBeenCalledWith(writeError);
        expect(hook.shown()).toEqual({ value: "stored", loading: false, error: writeError });
    });

    test("a read that settles after a write keeps the written value", async () => {
        const hook = await mount();
        await hook.write("new");
        await hook.writes[0].resolve();
        await hook.reads[0].resolve("stored");
        expect(hook.shown()).toEqual({ value: "new", loading: false, error: null });
    });

    test("a read that fails after a write reports no error", async () => {
        const hook = await mount();
        await hook.write("new");
        await hook.writes[0].resolve();
        await hook.reads[0].reject(readError);
        expect(hook.shown()).toEqual({ value: "new", loading: false, error: null });
    });

    test("a write that applies after a failed read clears its error", async () => {
        const hook = await mount();
        await hook.write("new");
        await hook.reads[0].reject(readError);
        await hook.writes[0].resolve();
        expect(hook.shown()).toEqual({ value: "new", loading: false, error: null });
    });

    test("of overlapping writes, the one called last wins", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("first");
        await hook.write("second");
        await hook.writes[1].resolve();
        await hook.writes[0].resolve();
        expect(hook.shown()).toEqual({ value: "second", loading: false, error: null });
    });

    test.each([
        ["before", [0, 1]],
        ["after", [1, 0]],
    ])(
        "an earlier write that fails %s a later one applies leaves no error",
        async (_when, order) => {
            const hook = await mount();
            await hook.reads[0].resolve("stored");
            await hook.write("first");
            await hook.write("second");
            for (const i of order) {
                await (i === 0 ? hook.writes[0].reject(writeError) : hook.writes[1].resolve());
            }
            expect(hook.shown()).toEqual({ value: "second", loading: false, error: null });
        },
    );

    test("a later write's failure stays when an earlier one applies", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("first");
        await hook.write("second");
        await hook.writes[1].reject(writeError);
        await hook.writes[0].resolve();
        expect(hook.shown()).toEqual({ value: "first", loading: false, error: writeError });
    });

    test("when overlapping writes all fail, the error is the last one's", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("first");
        await hook.write("second");
        const secondError = new Error("second write failed");
        await hook.writes[1].reject(secondError);
        await hook.writes[0].reject(writeError);
        expect(hook.shown()).toEqual({ value: "stored", loading: false, error: secondError });
    });

    test("a changed default shows without another read, and only while the key is missing", async () => {
        const hook = await mount();
        await hook.reads[0].resolve(null);
        await hook.setKey("a", "other");
        expect(hook.shown()).toEqual({ value: "other", loading: false, error: null });
        await hook.write("new");
        await hook.writes[0].resolve();
        await hook.setKey("a", "third");
        expect(hook.shown()).toEqual({ value: "new", loading: false, error: null });
        expect(hook.reads).toHaveLength(1);
    });

    test("a write that settles after the key changed leaves the new key alone", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        const first = await hook.write("first");
        const second = await hook.write("second");
        await hook.setKey("b");
        expect(hook.reads[1].key).toBe("b");
        await hook.reads[1].resolve("stored under b");
        const shown = { value: "stored under b", loading: false, error: null };
        await hook.writes[0].resolve();
        expect(hook.shown()).toEqual(shown);
        await hook.writes[1].reject(writeError);
        expect(hook.shown()).toEqual(shown);
        expect(first).toHaveBeenCalledWith("resolved");
        expect(second).toHaveBeenCalledWith(writeError);
    });

    test("a write that settles during the new key's read does not displace it", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("new");
        await hook.setKey("b");
        await hook.writes[0].resolve();
        await hook.reads[1].resolve("stored under b");
        expect(hook.shown()).toEqual({ value: "stored under b", loading: false, error: null });
    });

    test("a read that settles after the key changed leaves the new key alone", async () => {
        const hook = await mount();
        await hook.setKey("b");
        await hook.setKey("c");
        await hook.reads[2].resolve("stored under c");
        const shown = { value: "stored under c", loading: false, error: null };
        await hook.reads[0].resolve("stored");
        expect(hook.shown()).toEqual(shown);
        await hook.reads[1].reject(readError);
        expect(hook.shown()).toEqual(shown);
    });

    test("a key change clears the error and loads again", async () => {
        const hook = await mount();
        await hook.reads[0].reject(readError);
        await hook.setKey("b");
        expect(hook.shown()).toEqual({ value: "default", loading: true, error: null });
    });

    test("a new write clears the last one's error, but not when called for a key the hook has left", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("first");
        await hook.writes[0].reject(writeError);
        await hook.write("second");
        expect(hook.shown().error).toBeNull();

        const setUnderA = hook.setter();
        await hook.setKey("b");
        await hook.reads[1].reject(readError);
        await act(async () => void setUnderA("third"));
        expect(hook.writes[2].key).toBe("a");
        expect(hook.shown().error).toBe(readError);
    });

    test("a pending write still shows after the key changed and came back", async () => {
        const hook = await mount();
        await hook.reads[0].resolve("stored");
        await hook.write("new");
        await hook.setKey("b");
        await hook.write("new under b");
        await hook.writes[1].resolve();
        await hook.setKey("a");
        await hook.reads[2].resolve("stored");
        await hook.writes[0].resolve();
        expect(hook.shown()).toEqual({ value: "new", loading: false, error: null });
    });
});

test.each([
    ["useLocalStorage", useLocalStorage<string>],
    ["useLocalStorageString", useLocalStorageString],
])("%s: an effect that saves the same value on every render stops", async (_name, useHook) => {
    const write = vi.fn(async () => {});
    const read = async () => "stored";
    const localStorage = { get: read, getJSON: read, set: write, setJSON: write };
    let value: unknown;
    function Probe() {
        const [stored, setStored] = useHook("a");
        value = stored;
        useEffect(() => {
            // The limit ends the test when the loop is back.
            if (write.mock.calls.length < 20) void setStored("saved");
        });
        return null;
    }
    await act(async () => {
        mounted = create(
            createElement(
                ProductSDKContext.Provider,
                { value: { localStorage } as unknown as App },
                createElement(Probe),
            ),
        );
    });
    expect(value).toBe("saved");
    expect(write.mock.calls.length).toBeLessThan(20);
});

test.each([
    ["missing", null],
    ["stored", ["saved"]],
])("an inline default reads a %s key once", async (_when, stored) => {
    const { app, reads } = pendingStore();
    let value: unknown;
    function Probe() {
        [value] = useLocalStorage<string[]>("list", []);
        return null;
    }
    await act(async () => {
        mounted = create(
            createElement(ProductSDKContext.Provider, { value: app }, createElement(Probe)),
        );
    });
    await reads[0].resolve(stored);
    expect(reads).toHaveLength(1);
    expect(value).toEqual(stored ?? []);
});

describe("in a storage that can be subscribed to", () => {
    type Item = { n: number };

    async function mount(fallback?: Item) {
        const { app, ...store } = watchedStore();
        let result!: ReturnType<typeof useLocalStorage<Item>>;
        const values: (Item | null)[] = [];
        const loaded: (Item | null)[] = [];
        function Probe({ storageKey }: { storageKey: string }) {
            result = useLocalStorage<Item>(storageKey, fallback);
            if (values.at(-1) !== result[0]) values.push(result[0]);
            if (!result[2].loading) loaded.push(result[0]);
            return null;
        }
        const tree = (storageKey: string) =>
            createElement(
                ProductSDKContext.Provider,
                { value: app },
                createElement(Probe, { storageKey }),
            );
        await act(async () => {
            mounted = create(tree("a"));
        });
        return {
            ...store,
            /** Each value shown, in turn. */
            values,
            /** The value of each render that wasn't loading. */
            loaded,
            shown: () => ({ value: result[0], ...result[2] }),
            setKey: (storageKey: string) => act(async () => mounted?.update(tree(storageKey))),
            write: (value: Item) => act(async () => void result[1](value).catch(() => {})),
        };
    }
    const settled = { loading: false, error: null };

    test("a wallet switch shows the new wallet's value, or the default when it has none", async () => {
        const fallback = { n: 0 };
        const hook = await mount(fallback);
        await hook.reads[0].resolve({ n: 1 });
        await hook.update('{"n":1}');
        await hook.update('{"n":2}');
        expect(hook.shown()).toEqual({ value: { n: 2 }, ...settled });
        await hook.update(null);
        expect(hook.shown().value).toBe(fallback);
        expect(hook.reads).toHaveLength(1);
    });

    test("an update that repeats what shows keeps the same object", async () => {
        const hook = await mount();
        const stored = { n: 1 };
        await hook.reads[0].resolve(stored);
        await hook.update('{"n":1}');
        expect(hook.shown().value).toBe(stored);
        // The host may send a write's own update before its answer, or after it.
        const [first, second] = [{ n: 2 }, { n: 3 }];
        await hook.write(first);
        await hook.update('{"n":2}');
        await hook.writes[0].resolve();
        expect(hook.shown().value).toBe(first);
        await hook.write(second);
        await hook.writes[1].resolve();
        await hook.update('{"n":3}');
        expect(hook.shown().value).toBe(second);
        expect(hook.reads).toHaveLength(1);
    });

    test("a read that settles after an update changes nothing", async () => {
        const hook = await mount();
        await hook.update('{"n":2}');
        expect(hook.shown()).toEqual({ value: { n: 2 }, ...settled });
        await hook.reads[0].reject(new Error("read failed"));
        expect(hook.shown()).toEqual({ value: { n: 2 }, ...settled });

        await hook.setKey("b");
        await hook.update('{"n":4}', "b");
        await hook.reads[1].resolve({ n: 3 });
        expect(hook.shown()).toEqual({ value: { n: 4 }, ...settled });
    });

    test("a wallet switch during a write shows the new wallet's value once the write settles", async () => {
        const hook = await mount();
        await hook.reads[0].resolve({ n: 1 });
        await hook.write({ n: 2 });
        await hook.update('{"n":2}');
        await hook.update('{"n":9}');
        await hook.writes[0].resolve();
        await hook.reads[1].resolve({ n: 9 });
        expect(hook.shown()).toEqual({ value: { n: 9 }, ...settled });

        // The same when the write fails, which stays reported.
        const failed = new Error("write failed");
        await hook.write({ n: 3 });
        await hook.update('{"n":7}');
        await hook.writes[1].reject(failed);
        await hook.reads[2].resolve({ n: 7 });
        expect(hook.shown()).toEqual({ value: { n: 7 }, loading: false, error: failed });
    });

    test("an earlier write's late update never replaces a later write", async () => {
        const hook = await mount();
        await hook.reads[0].resolve({ n: 0 });
        await hook.write({ n: 1 });
        await hook.writes[0].resolve();
        await hook.write({ n: 2 });
        await hook.update('{"n":1}');
        await hook.writes[1].resolve();
        await hook.reads[1].resolve({ n: 2 });
        await hook.update('{"n":2}');
        expect(hook.values).toEqual([null, { n: 0 }, { n: 1 }, { n: 2 }]);
    });

    test("a read after a write is dropped when another write or update came since", async () => {
        const hook = await mount();
        await hook.reads[0].resolve({ n: 0 });
        await hook.write({ n: 1 });
        await hook.update('{"n":5}');
        await hook.writes[0].resolve();
        await hook.update('{"n":6}');
        await hook.reads[1].resolve({ n: 5 });
        expect(hook.shown().value).toEqual({ n: 6 });

        await hook.write({ n: 2 });
        await hook.update('{"n":5}');
        await hook.writes[1].resolve();
        await hook.write({ n: 3 });
        await hook.writes[2].resolve();
        await hook.reads[2].resolve({ n: 2 });
        expect(hook.shown().value).toEqual({ n: 3 });
    });

    test("never shows the old value as loaded when an update comes before the read", async () => {
        const fallback = { n: 0 };
        const hook = await mount(fallback);
        await hook.update('{"n":2}');
        expect(hook.loaded[0]).toEqual({ n: 2 });
        const failing = await mount(fallback);
        await failing.update("dark");
        expect(failing.loaded[0]).toBe(fallback);
    });

    test("a missed wallet switch is read again after a later write fails too", async () => {
        const hook = await mount();
        await hook.reads[0].resolve({ n: 0 });
        await hook.write({ n: 1 });
        await hook.update('{"n":5}');
        await hook.writes[0].resolve();
        await hook.write({ n: 3 });
        await hook.reads[1].resolve({ n: 5 });
        await hook.writes[1].reject(new Error("write failed"));
        await hook.reads[2].resolve({ n: 5 });
        expect(hook.shown().value).toEqual({ n: 5 });
        // Caught up, so the next write needs no read.
        await hook.write({ n: 6 });
        await hook.writes[2].resolve();
        expect(hook.reads).toHaveLength(3);
    });

    test("a failed read after a missed wallet switch shows the default and the error", async () => {
        const fallback = { n: 0 };
        const failed = new Error("read failed");
        const hook = await mount(fallback);
        await hook.reads[0].resolve({ n: 7 });
        await hook.write({ n: 1 });
        await hook.update('{"n":5}');
        await hook.writes[0].resolve();
        await hook.reads[1].reject(failed);
        expect(hook.shown()).toEqual({ value: fallback, loading: false, error: failed });
        await hook.write({ n: 2 });
        await hook.writes[1].resolve();
        expect(hook.reads).toHaveLength(2);
        expect(hook.shown()).toEqual({ value: { n: 2 }, ...settled });
    });

    test("an update spaced differently keeps the same object", async () => {
        const hook = await mount();
        const stored = { n: 1 };
        await hook.reads[0].resolve(stored);
        await hook.update('{ "n": 1 }');
        expect(hook.shown().value).toBe(stored);
    });

    test("an update that isn't JSON sets the error, and the next one clears it", async () => {
        const fallback = { n: 0 };
        const hook = await mount(fallback);
        await hook.reads[0].resolve({ n: 1 });
        await hook.update("dark");
        expect(hook.shown().value).toBe(fallback);
        expect(hook.shown().error).toBeInstanceOf(SyntaxError);
        await hook.update('{"n":2}');
        expect(hook.shown()).toEqual({ value: { n: 2 }, ...settled });
    });

    test("follows only the current key, until it unmounts", async () => {
        const hook = await mount();
        expect(hook.watched()).toEqual(["a"]);
        await hook.setKey("b");
        expect(hook.watched()).toEqual(["b"]);
        await act(async () => mounted?.unmount());
        expect(hook.watched()).toEqual([]);
    });

    test("an empty string stays after its own update, and the next wallet's missing key shows the default", async () => {
        const { app, reads, writes, update } = watchedStore();
        let result!: ReturnType<typeof useLocalStorageString>;
        function Probe() {
            result = useLocalStorageString("a", "default");
            return null;
        }
        await act(async () => {
            mounted = create(
                createElement(ProductSDKContext.Provider, { value: app }, createElement(Probe)),
            );
        });
        await reads[0].resolve("stored");
        await act(async () => void result[1](""));
        await writes[0].resolve();
        await update(null);
        expect(result[0]).toBe("");
        await update(null);
        expect(result[0]).toBe("default");
    });

    test("shows what the app writes elsewhere, through the SDK's own storage", async () => {
        const app = createFakeApp();
        let value: unknown;
        function Probe() {
            [value] = useLocalStorage<Item>("a");
            return null;
        }
        await act(async () => {
            mounted = create(
                createElement(ProductSDKContext.Provider, { value: app }, createElement(Probe)),
            );
        });
        await act(async () => app.localStorage.setJSON("a", { n: 1 }));
        expect(value).toEqual({ n: 1 });
        await act(async () => app.localStorage.remove("a"));
        expect(value).toBeNull();
    });
});
