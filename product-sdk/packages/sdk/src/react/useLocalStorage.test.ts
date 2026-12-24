// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { App } from "../core/types.js";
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
    return { app: { localStorage } as unknown as App, reads, writes };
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
