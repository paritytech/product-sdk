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
 * @param defaultValue - Default value if key doesn't exist or can't be read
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
 * @param defaultValue - Default value if key doesn't exist or can't be read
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
 * - A read that settles after a write has applied keeps the written value and
 *   reports no error.
 * - Of overlapping writes, the one called last wins, whatever order they
 *   settle in.
 * - A write to a key the hook has left changes neither the value nor `error`;
 *   its caller still gets the result.
 */
function useStoredValue<T>(
    key: string,
    defaultValue: T | undefined,
    read: (app: App, key: string) => Promise<T | null>,
    write: (app: App, key: string, value: T) => Promise<void>,
): StoredValue<T> {
    const app = useProductSDK();

    const [value, setValue] = useState<T | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);
    // Writes are numbered as they are called. `applied` is the number of the
    // last one whose value shows, so a read or write that settles behind it
    // changes nothing.
    const called = useRef(0);
    const applied = useRef(0);
    const currentKey = useRef(key);
    currentKey.current = key;

    useEffect(() => {
        let mounted = true;
        const appliedAtStart = applied.current;
        setLoading(true);
        setError(null);
        read(app, key).then(
            (stored) => {
                if (!mounted) return;
                if (applied.current === appliedAtStart) setValue(stored ?? defaultValue ?? null);
                setLoading(false);
            },
            (e: unknown) => {
                if (!mounted) return;
                if (applied.current === appliedAtStart) {
                    // Not the previous key's value, which may still be set.
                    setValue(defaultValue ?? null);
                    setError(e instanceof Error ? e : new Error(String(e)));
                }
                setLoading(false);
            },
        );
        return () => {
            mounted = false;
        };
    }, [app, key, defaultValue, read]);

    const setStoredValue = useCallback(
        async (newValue: T) => {
            const number = ++called.current;
            const onKey = () => currentKey.current === key;
            if (onKey()) setError(null);
            try {
                await write(app, key, newValue);
            } catch (e) {
                if (onKey()) setError(e instanceof Error ? e : new Error(String(e)));
                throw e;
            }
            if (onKey() && number > applied.current) {
                applied.current = number;
                setValue(newValue);
            }
        },
        [app, key, write],
    );

    return [value, setStoredValue, { loading, error }];
}
