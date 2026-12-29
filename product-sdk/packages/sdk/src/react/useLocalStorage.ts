// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * useLocalStorage hook
 */

import { useState, useEffect, useCallback, useRef } from "react";
import type { App } from "../core/types.js";
import { useProductSDK } from "./context.js";

type StoredValue<T> = [
    T | null,
    (value: T) => Promise<void>,
    { loading: boolean; error: Error | null },
];

/**
 * Hook for key-value storage operations
 *
 * Follows the key: a change made elsewhere shows, and so does the new wallet's
 * value after a sign-in, sign-out or wallet switch, on a host that keeps storage
 * per wallet (truapi 0.35 and later).
 *
 * A failed read, or a stored value that isn't valid JSON, sets `error` and
 * shows `defaultValue`. The setter sets `error` and rejects when the write
 * fails, so catch it where it is called.
 *
 * @param key - Storage key
 * @param defaultValue - Shown once the read finds no key or fails. The value is
 *   then this very object, so an object or array written inline is a new value
 *   on each render: hoist or memoize it if an effect or memo depends on it.
 *
 * @example
 * ```tsx
 * function ThemeToggle() {
 *   const [theme, setTheme, { loading }] = useLocalStorage('theme', 'light');
 *
 *   if (loading) return <div>Loading...</div>;
 *
 *   return (
 *     <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light').catch(() => {})}>
 *       Current: {theme}
 *     </button>
 *   );
 * }
 * ```
 */
export function useLocalStorage<T = string>(key: string, defaultValue?: T): StoredValue<T> {
    return useStoredValue<T>(key, defaultValue, jsonFormat as Format<T>);
}

/**
 * Hook for string storage (simpler API)
 *
 * Follows the key as {@link useLocalStorage} does.
 *
 * A failed read sets `error` and shows `defaultValue`. The setter sets `error`
 * and rejects when the write fails, so catch it where it is called.
 *
 * @param key - Storage key
 * @param defaultValue - Shown once the read finds no key or fails
 */
export function useLocalStorageString(key: string, defaultValue?: string): StoredValue<string> {
    return useStoredValue<string>(key, defaultValue, stringFormat);
}

/** How a hook's values are stored. `text` and `parse` match what `subscribe` gives. */
interface Format<T> {
    read(app: App, key: string): Promise<T | null>;
    write(app: App, key: string, value: T): Promise<void>;
    text(value: T | null): string | null;
    parse(text: string | null): T | null;
}

const jsonFormat: Format<unknown> = {
    read: (app, key) => app.localStorage.getJSON(key),
    write: (app, key, value) => app.localStorage.setJSON(key, value),
    text: (value) => JSON.stringify(value),
    parse: (text) => (text === null ? null : JSON.parse(text)),
};

const stringFormat: Format<string> = {
    read: (app, key) => app.localStorage.get(key),
    write: (app, key, value) => app.localStorage.set(key, value),
    // An empty string is stored, but reads as a missing key.
    text: (value) => value || null,
    parse: (text) => text,
};

/**
 * The state both hooks share. What shows is the last of the key's read and its
 * successful writes to settle, with these rules:
 * - A read that settles after a write applied during it keeps the written
 *   value, and its own failure is not reported.
 * - Of overlapping writes, the one called last wins, whatever order they
 *   settle in. A write that applies clears the error of the read and of the
 *   writes called before it, and one that fails behind it reports nothing.
 *   When several fail, the error is that of the one called last.
 * - A write that settles while the hook is on another key changes neither the
 *   value nor `error`; its caller still gets the result.
 *
 * Where storage can be subscribed to, each update shows too, with these rules:
 * - An update that repeats what shows changes nothing, so an object keeps its
 *   identity after its own write.
 * - Updates during a write don't say whether they came before it, so they don't
 *   show. Once no write is pending, the key is read again, unless the last of
 *   them was the write's own.
 */
function useStoredValue<T>(
    key: string,
    defaultValue: T | undefined,
    format: Format<T>,
): StoredValue<T> {
    const app = useProductSDK();

    // `missing` shows the default. Filled in below, not here, so that a default
    // written inline, new on each render, is not a reason to read again.
    const [stored, setStored] = useState<{ value: T | null; missing: boolean }>({
        value: null,
        missing: false,
    });
    const [loading, setLoading] = useState(true);
    // `write` is the number of the write that failed, 0 for a read.
    const [failure, setFailure] = useState<{ error: Error; write: number } | null>(null);
    const writes = useRef(new Map<string, KeyWrites>());
    const currentKey = useRef(key);

    // Not during render: a render React discards must not move the key.
    useEffect(() => {
        currentKey.current = key;
    }, [key]);

    useEffect(() => {
        let mounted = true;
        const count = keyWrites(writes.current, key);
        const appliedAtStart = count.applied;
        // Updates shown, so a read that settles behind one changes nothing.
        let updates = 0;
        count.written = undefined;
        count.missed = undefined;
        setLoading(true);
        setFailure(null);
        const readFailed = (e: unknown) => {
            // Not the previous key's value, which may still be set.
            setStored({ value: null, missing: true });
            setFailure({ error: toError(e), write: 0 });
        };
        const update = (value: T | null, text: string | null) => {
            updates++;
            count.missed = undefined;
            const written = count.written;
            count.written = undefined;
            // Our own write shows already, as the caller passed it.
            if (!written || written.text !== text) {
                setStored((current) => {
                    const same = current.missing
                        ? value == null
                        : value != null && format.text(current.value) === text;
                    return same ? current : { value, missing: value == null };
                });
                setFailure((current) => (current?.write === 0 ? null : current));
            }
            // Last: where React doesn't batch, each of these renders on its own,
            // and none may show the old value as loaded.
            setLoading(false);
        };
        const updateFailed = (e: unknown) => {
            updates++;
            count.missed = undefined;
            count.written = undefined;
            readFailed(e);
            setLoading(false);
        };
        const stop = app.localStorage.subscribe?.(key, (text) => {
            if (!mounted) return;
            if (count.pending > 0) {
                count.missed = { text };
                return;
            }
            let value: T | null;
            try {
                value = format.parse(text);
            } catch (e) {
                updateFailed(e);
                return;
            }
            // Not `text` itself, which may be spaced as `setJSON` never would.
            update(value, text === null ? null : format.text(value));
        });
        count.readAgain = () => {
            const [called, shown] = [count.called, updates];
            const current = () => mounted && count.called === called && updates === shown;
            format.read(app, key).then(
                (value) => {
                    if (current()) update(value, format.text(value));
                },
                // What shows may be the previous wallet's.
                (e: unknown) => {
                    if (current()) updateFailed(e);
                },
            );
        };
        format.read(app, key).then(
            (value) => {
                if (!mounted) return;
                if (count.applied === appliedAtStart && updates === 0) {
                    setStored({ value, missing: value == null });
                }
                setLoading(false);
            },
            (e: unknown) => {
                if (!mounted) return;
                if (count.applied === appliedAtStart && updates === 0) readFailed(e);
                setLoading(false);
            },
        );
        return () => {
            mounted = false;
            stop?.();
        };
    }, [app, key, format]);

    const setStoredValue = useCallback(
        async (newValue: T) => {
            const count = keyWrites(writes.current, key);
            const number = ++count.called;
            count.pending++;
            const settled = () => {
                if (--count.pending > 0 || !count.missed || !onKey()) return;
                if (count.missed.text === count.written?.text) {
                    count.missed = undefined;
                    count.written = undefined;
                } else {
                    count.readAgain?.();
                }
            };
            const onKey = () => currentKey.current === key;
            if (onKey()) setFailure(null);
            try {
                await format.write(app, key, newValue);
            } catch (e) {
                if (onKey() && number > count.applied) {
                    setFailure((current) =>
                        current && current.write > number
                            ? current
                            : { error: toError(e), write: number },
                    );
                }
                settled();
                throw e;
            }
            if (onKey() && number > count.applied) {
                count.applied = number;
                count.written = { text: format.text(newValue) };
                // Keep the state for the same value: a new object would render again,
                // and an effect that saves on each render would never stop.
                setStored((current) =>
                    !current.missing && Object.is(current.value, newValue)
                        ? current
                        : { value: newValue, missing: false },
                );
                // A later write's failure stays.
                setFailure((current) => (current && current.write > number ? current : null));
            }
            settled();
        },
        [app, key, format],
    );

    const value = stored.missing ? (defaultValue ?? null) : stored.value;
    return [value, setStoredValue, { loading, error: failure?.error ?? null }];
}

/**
 * A key's writes, numbered as they are called. `applied` is the number of the
 * last one whose value shows, so a read or write that settles behind it changes
 * nothing. Counted per key, so writes to another key never outrank this one's.
 */
interface KeyWrites {
    called: number;
    applied: number;
    pending: number;
    /** What the last applied write stored, while it still shows. */
    written?: { text: string | null };
    /** The last update that came while a write was pending, until a newer one or a read shows. */
    missed?: { text: string | null };
    readAgain?: () => void;
}

function keyWrites(keys: Map<string, KeyWrites>, key: string): KeyWrites {
    let writes = keys.get(key);
    if (!writes) {
        writes = { called: 0, applied: 0, pending: 0 };
        keys.set(key, writes);
    }
    return writes;
}

function toError(e: unknown): Error {
    return e instanceof Error ? e : new Error(String(e));
}
