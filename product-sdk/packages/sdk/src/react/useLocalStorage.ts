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
    return useStoredValue<T>(key, defaultValue, readJSON, writeJSON);
}

/**
 * Hook for string storage (simpler API)
 *
 * A failed read sets `error` and shows `defaultValue`. The setter sets `error`
 * and rejects when the write fails, so catch it where it is called.
 *
 * @param key - Storage key
 * @param defaultValue - Shown once the read finds no key or fails
 */
export function useLocalStorageString(key: string, defaultValue?: string): StoredValue<string> {
    return useStoredValue<string>(key, defaultValue, readString, writeString);
}

const readJSON = <T>(app: App, key: string) => app.localStorage.getJSON<T>(key);
const writeJSON = <T>(app: App, key: string, value: T) => app.localStorage.setJSON(key, value);
const readString = (app: App, key: string) => app.localStorage.get(key);
const writeString = (app: App, key: string, value: string) => app.localStorage.set(key, value);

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
 */
function useStoredValue<T>(
    key: string,
    defaultValue: T | undefined,
    read: (app: App, key: string) => Promise<T | null>,
    write: (app: App, key: string, value: T) => Promise<void>,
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
    const writes = useRef(new Map<string, WriteCount>());
    const currentKey = useRef(key);

    // Not during render: a render React discards must not move the key.
    useEffect(() => {
        currentKey.current = key;
    }, [key]);

    useEffect(() => {
        let mounted = true;
        const count = writeCount(writes.current, key);
        const appliedAtStart = count.applied;
        setLoading(true);
        setFailure(null);
        read(app, key).then(
            (value) => {
                if (!mounted) return;
                if (count.applied === appliedAtStart) setStored({ value, missing: value == null });
                setLoading(false);
            },
            (e: unknown) => {
                if (!mounted) return;
                if (count.applied === appliedAtStart) {
                    // Not the previous key's value, which may still be set.
                    setStored({ value: null, missing: true });
                    setFailure({ error: toError(e), write: 0 });
                }
                setLoading(false);
            },
        );
        return () => {
            mounted = false;
        };
    }, [app, key, read]);

    const setStoredValue = useCallback(
        async (newValue: T) => {
            const count = writeCount(writes.current, key);
            const number = ++count.called;
            const onKey = () => currentKey.current === key;
            if (onKey()) setFailure(null);
            try {
                await write(app, key, newValue);
            } catch (e) {
                if (onKey() && number > count.applied) {
                    setFailure((current) =>
                        current && current.write > number
                            ? current
                            : { error: toError(e), write: number },
                    );
                }
                throw e;
            }
            if (onKey() && number > count.applied) {
                count.applied = number;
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
        },
        [app, key, write],
    );

    const value = stored.missing ? (defaultValue ?? null) : stored.value;
    return [value, setStoredValue, { loading, error: failure?.error ?? null }];
}

/**
 * A key's writes, numbered as they are called. `applied` is the number of the
 * last one whose value shows, so a read or write that settles behind it changes
 * nothing. Counted per key, so writes to another key never outrank this one's.
 */
type WriteCount = { called: number; applied: number };

function writeCount(counts: Map<string, WriteCount>, key: string): WriteCount {
    let count = counts.get(key);
    if (!count) {
        count = { called: 0, applied: 0 };
        counts.set(key, count);
    }
    return count;
}

function toError(e: unknown): Error {
    return e instanceof Error ? e : new Error(String(e));
}
