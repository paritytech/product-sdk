// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { ProductMerchantError } from "./errors.js";

export interface HostWatch {
    unsubscribe(): void;
    onInterrupt(callback: (reason?: unknown) => void): () => void;
}

/** Own a host watch, including initial events delivered before the host returns its handle. */
export function createWatch(onError: (error: unknown) => void, endedMessage: string) {
    let active = true;
    let cleanup: (() => void) | undefined;
    const unsubscribe = () => {
        if (!active) return;
        active = false;
        const close = cleanup;
        cleanup = undefined;
        close?.();
    };
    const fail = (error: unknown) => {
        if (!active) return;
        unsubscribe();
        onError(error);
    };

    function start<T>(open: (next: (item: T) => void) => HostWatch, onItem: (item: T) => void) {
        if (!active) return;
        type InitialEvent = { item: T } | { reason: unknown };
        let opening = true;
        let initial: InitialEvent[] | undefined;
        const interrupt = (reason?: unknown) => {
            fail(reason ?? new ProductMerchantError(endedMessage));
        };
        try {
            const subscription = open((item) => {
                if (opening) {
                    initial ??= [];
                    initial.push({ item });
                } else if (active) {
                    onItem(item);
                }
            });
            cleanup = () => subscription.unsubscribe();
            const removeInterrupt = subscription.onInterrupt((reason) => {
                if (opening) {
                    initial ??= [];
                    initial.push({ reason });
                } else {
                    interrupt(reason);
                }
            });
            cleanup = () => {
                removeInterrupt();
                subscription.unsubscribe();
            };
        } catch (error) {
            opening = false;
            initial = undefined;
            fail(error);
            return;
        }
        opening = false;
        const events = initial;
        initial = undefined;
        // Dispatch only after both teardown hooks exist and outside the host error boundary.
        if (events) {
            for (const event of events) {
                if (!active) break;
                if ("item" in event) onItem(event.item);
                else interrupt(event.reason);
            }
        }
    }

    return { start, unsubscribe, fail, isActive: () => active };
}
