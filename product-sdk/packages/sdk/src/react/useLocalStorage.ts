// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * useLocalStorage hook
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useProductSDK } from "./context.js";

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
export function useLocalStorage<T = string>(
    key: string,
    defaultValue?: T,
): [T | null, (value: T) => Promise<void>, { loading: boolean; error: Error | null }] {
    const app = useProductSDK();

    const [value, setValue] = useState<T | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);
    // Bumped by each write to the current key, so a read that settles after
    // one keeps its value. A write to a key the hook has left changes nothing.
    const writes = useRef(0);
    const currentKey = useRef(key);
    currentKey.current = key;

    // Load initial value
    useEffect(() => {
        let mounted = true;

        const loadValue = async () => {
            const writesAtStart = writes.current;
            try {
                setLoading(true);
                setError(null);
                const stored = await app.localStorage.getJSON<T>(key);
                if (mounted) {
                    if (writes.current === writesAtStart) setValue(stored ?? defaultValue ?? null);
                    setLoading(false);
                }
            } catch (e) {
                if (mounted) {
                    // Not the previous key's value, which may still be set.
                    if (writes.current === writesAtStart) {
                        setValue(defaultValue ?? null);
                        setError(e instanceof Error ? e : new Error(String(e)));
                    }
                    setLoading(false);
                }
            }
        };

        loadValue();

        return () => {
            mounted = false;
        };
    }, [app, key, defaultValue]);

    const setStoredValue = useCallback(
        async (newValue: T) => {
            try {
                setError(null);
                await app.localStorage.setJSON(key, newValue);
                if (currentKey.current !== key) return;
                writes.current++;
                setValue(newValue);
            } catch (e) {
                setError(e instanceof Error ? e : new Error(String(e)));
                throw e;
            }
        },
        [app, key],
    );

    return [value, setStoredValue, { loading, error }];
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
export function useLocalStorageString(
    key: string,
    defaultValue?: string,
): [string | null, (value: string) => Promise<void>, { loading: boolean; error: Error | null }] {
    const app = useProductSDK();

    const [value, setValue] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);
    // Bumped by each write to the current key, so a read that settles after
    // one keeps its value. A write to a key the hook has left changes nothing.
    const writes = useRef(0);
    const currentKey = useRef(key);
    currentKey.current = key;

    useEffect(() => {
        let mounted = true;

        const loadValue = async () => {
            const writesAtStart = writes.current;
            try {
                setLoading(true);
                setError(null);
                const stored = await app.localStorage.get(key);
                if (mounted) {
                    if (writes.current === writesAtStart) setValue(stored ?? defaultValue ?? null);
                    setLoading(false);
                }
            } catch (e) {
                if (mounted) {
                    // Not the previous key's value, which may still be set.
                    if (writes.current === writesAtStart) {
                        setValue(defaultValue ?? null);
                        setError(e instanceof Error ? e : new Error(String(e)));
                    }
                    setLoading(false);
                }
            }
        };

        loadValue();

        return () => {
            mounted = false;
        };
    }, [app, key, defaultValue]);

    const setStoredValue = useCallback(
        async (newValue: string) => {
            try {
                setError(null);
                await app.localStorage.set(key, newValue);
                if (currentKey.current !== key) return;
                writes.current++;
                setValue(newValue);
            } catch (e) {
                setError(e instanceof Error ? e : new Error(String(e)));
                throw e;
            }
        },
        [app, key],
    );

    return [value, setStoredValue, { loading, error }];
}
