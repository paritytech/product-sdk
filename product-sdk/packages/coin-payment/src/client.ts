// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0

import {
    scale,
    UnsupportedMessageError,
    type CallErrorValue,
    type CoinPaymentCheque,
    type CoinPaymentClearingReference,
    type CoinPaymentError,
    type CoinPaymentStatus as WireStatus,
    type HostCoinPaymentDepositRequest,
    type ObservableLike,
    type ResultAsync,
    type Subscription,
    type TrUApiClient,
    type VersionedHostCoinPaymentDepositError,
} from "@parity/truapi";
import {
    CoinPaymentException,
    type Cheque,
    type ChequeProgress,
    type ClearingReference,
    type CoinPaymentHostApi,
    type CoinPaymentListener,
    type CoinPaymentStatus,
    type CoinPaymentSubscription,
    type ListedPurse,
} from "./types.js";

type WireError = CallErrorValue<VersionedHostCoinPaymentDepositError>;
type PublishedCoinPayment = TrUApiClient["coinPayment"];

// #2151 adds these methods to the Rust trait. Only call them if the injected
// binding supplies them; the published 0.34 binding cannot encode them.
interface CoinPaymentExtensions {
    listPurses(request: Record<string, never>): ResultAsync<{ purses: ListedPurse[] }, WireError>;
    cancelCheque(input: {
        request: HostCoinPaymentDepositRequest;
    }): ObservableLike<WireStatus, WireError>;
    chequeStatus(input: {
        request: HostCoinPaymentDepositRequest;
    }): ObservableLike<ChequeProgress, WireError>;
}

export type TruApiCoinPayment = Pick<PublishedCoinPayment, keyof PublishedCoinPayment> &
    Partial<CoinPaymentExtensions>;

export interface CreateCoinPaymentClientOptions {
    truapi: TruApiCoinPayment | { coinPayment: TruApiCoinPayment } | null | undefined;
}

/** Adapt the CoinPayment API of the injected TrUAPI client. */
export function createCoinPaymentClient({
    truapi,
}: CreateCoinPaymentClientOptions): CoinPaymentHostApi {
    const service = truapi && ("coinPayment" in truapi ? truapi.coinPayment : truapi);
    if (!service) throw unavailable("CoinPayment");

    return {
        async createPurse(name) {
            return (await runCall(() => service.createPurse({ name }))).purse;
        },
        async queryPurse(purse) {
            return (await runCall(() => service.queryPurse({ purse }))).info;
        },
        async createReceivable(into) {
            const { receivable } = await runCall(() => service.createReceivable({ into }));
            return scale.hexToBytes(receivable);
        },
        async createCheque(from, to, amount) {
            const { cheque } = await runCall(() =>
                service.createCheque({ from, to: scale.bytesToHex(to), amount }),
            );
            return fromWireCheque(cheque);
        },
        rebalancePurse(from, to, amount, onStatus, onError) {
            return watchStatus(
                () => service.rebalancePurse({ request: { from, to, amount } }),
                onStatus,
                onError,
            );
        },
        deletePurse(target, drainInto, onStatus, onError) {
            return watchStatus(
                () => service.deletePurse({ request: { target, drainInto } }),
                onStatus,
                onError,
            );
        },
        deposit(cheque, onStatus, onError) {
            return watchStatus(
                () => service.deposit({ request: { cheque: toWireCheque(cheque) } }),
                onStatus,
                onError,
            );
        },
        refund(receivable, onStatus, onError) {
            return watchStatus(
                () => service.refund({ request: { receivable: scale.bytesToHex(receivable) } }),
                onStatus,
                onError,
            );
        },
        listenForPayment(receivable, onCheque, onError, signal) {
            return new Promise<CoinPaymentListener>((resolve, reject) => {
                let ready = false;
                subscribe(
                    () =>
                        service.listenForPayment({
                            request: { receivable: scale.bytesToHex(receivable) },
                        }),
                    (item, unsubscribe) => {
                        if (item.tag === "Channel") {
                            if (ready) return;
                            const sssTopic = scale.hexToBytes(item.value.value.sssTopic);
                            ready = true;
                            resolve({ channel: { kind: "standard", sssTopic }, unsubscribe });
                        } else {
                            if (!ready) {
                                throw new CoinPaymentException(
                                    "internal",
                                    "CoinPayment sent a cheque before the handoff channel",
                                );
                            }
                            onCheque(fromWireCheque(item.value));
                        }
                    },
                    (error) => (ready ? onError(error) : reject(error)),
                    "CoinPayment listener ended",
                    signal && {
                        signal,
                        onAbort() {
                            if (!ready) reject(new CoinPaymentException("cancelled"));
                        },
                    },
                );
            });
        },
        async listPurses() {
            const method = service.listPurses;
            if (!method) throw unavailable("listPurses");
            return (await runCall(() => method.call(service, {}))).purses;
        },
        cancelCheque(cheque, onStatus, onError) {
            return watchStatus(
                () => {
                    if (!service.cancelCheque) throw unavailable("cancelCheque");
                    return service.cancelCheque({ request: { cheque: toWireCheque(cheque) } });
                },
                onStatus,
                onError,
            );
        },
        chequeStatus(cheque, onProgress, onError) {
            return subscribe(
                () => {
                    if (!service.chequeStatus) throw unavailable("chequeStatus");
                    return service.chequeStatus({ request: { cheque: toWireCheque(cheque) } });
                },
                (progress, unsubscribe) => {
                    if (progress.minting === 0 && progress.claimable === 0) unsubscribe();
                    onProgress(progress);
                },
                onError,
                "CoinPayment cheque status ended before settlement",
            );
        },
    };
}

async function runCall<T>(request: () => ResultAsync<T, WireError>): Promise<T> {
    let result;
    try {
        result = await request();
    } catch (error) {
        throw transportError(error);
    }
    if (result.isErr()) throw fromWireError(result.error);
    return result.value;
}

function watchStatus(
    source: () => ObservableLike<WireStatus, WireError>,
    onStatus: (status: CoinPaymentStatus) => void,
    onError: (error: CoinPaymentException) => void,
): CoinPaymentSubscription {
    return subscribe(
        source,
        (item, unsubscribe) => {
            const status = fromWireStatus(item);
            if (status.kind !== "clearing") unsubscribe();
            onStatus(status);
        },
        onError,
        "CoinPayment operation ended before a final status",
    );
}

function subscribe<T>(
    source: () => ObservableLike<T, WireError>,
    onItem: (item: T, unsubscribe: () => void) => void,
    onError: (error: CoinPaymentException) => void,
    completionError: string,
    cancellation?: { signal: AbortSignal; onAbort: () => void },
): CoinPaymentSubscription {
    let subscription: Subscription | undefined;
    let closed = false;
    const unsubscribe = () => {
        if (closed) return;
        closed = true;
        cancellation?.signal.removeEventListener("abort", abort);
        subscription?.unsubscribe();
        subscription = undefined;
    };
    const abort = () => {
        unsubscribe();
        cancellation?.onAbort();
    };
    const fail = (error: CoinPaymentException) => {
        if (closed) return;
        unsubscribe();
        onError(error);
    };

    if (cancellation?.signal.aborted) {
        abort();
        return { unsubscribe };
    }
    cancellation?.signal.addEventListener("abort", abort, { once: true });
    try {
        subscription = source().subscribe({
            next(item) {
                if (closed) return;
                try {
                    onItem(item, unsubscribe);
                } catch (error) {
                    fail(transportError(error));
                }
            },
            error(error) {
                fail(
                    error.reason === undefined
                        ? transportError(error.cause ?? error)
                        : fromWireError(error.reason),
                );
            },
            complete() {
                fail(new CoinPaymentException("internal", completionError));
            },
        });
    } catch (error) {
        fail(transportError(error));
    }
    // An observable may emit its final item before subscribe() returns its handle.
    if (closed) {
        subscription?.unsubscribe();
        subscription = undefined;
    }
    return { unsubscribe };
}

const errorCodes = {
    BalanceLow: "balanceLow",
    Denied: "denied",
    BadCoins: "badCoins",
    SnipedCoins: "snipedCoins",
    PurseNotFound: "purseNotFound",
    ReceivableNotFound: "receivableNotFound",
    UnsupportedChannel: "unsupportedChannel",
    UserAgentCapabilityUnavailable: "userAgentCapabilityUnavailable",
    Internal: "internal",
} satisfies { [E in CoinPaymentError]: Uncapitalize<E> };

function fromWireError(error: WireError): CoinPaymentException {
    switch (error.tag) {
        case "Domain":
            return new CoinPaymentException(errorCodes[error.value.value], undefined, {
                cause: error,
            });
        case "Denied":
            return new CoinPaymentException("denied", undefined, { cause: error });
        case "Unsupported":
            return unavailable("CoinPayment", error);
        case "Cancelled":
            return new CoinPaymentException("cancelled", undefined, { cause: error });
        case "MalformedFrame":
        case "HostFailure":
            return new CoinPaymentException("internal", error.value.reason, { cause: error });
    }
}

function unavailable(capability: string, cause?: unknown): CoinPaymentException {
    return new CoinPaymentException(
        "userAgentCapabilityUnavailable",
        `${capability} is unavailable`,
        { cause },
    );
}

function transportError(error: unknown): CoinPaymentException {
    if (error instanceof CoinPaymentException) return error;
    if (error instanceof UnsupportedMessageError) return unavailable("CoinPayment", error);
    return new CoinPaymentException(
        "internal",
        error instanceof Error ? error.message : undefined,
        { cause: error },
    );
}

function fromWireCheque({ id, amount, encryptedSecrets }: CoinPaymentCheque): Cheque {
    return {
        id: scale.hexToBytes(id),
        amount,
        encryptedSecrets: scale.hexToBytes(encryptedSecrets),
    };
}

function toWireCheque({ id, amount, encryptedSecrets }: Cheque): CoinPaymentCheque {
    return {
        id: scale.bytesToHex(id),
        amount,
        encryptedSecrets: scale.bytesToHex(encryptedSecrets),
    };
}

function fromWireReference({ root, leaves }: CoinPaymentClearingReference): ClearingReference {
    return {
        root: scale.hexToBytes(root),
        leaves: leaves.map(([coin, transaction]) => [
            scale.hexToBytes(coin),
            scale.hexToBytes(transaction),
        ]),
    };
}

function fromWireStatus({ tag, value }: WireStatus): CoinPaymentStatus {
    switch (tag) {
        case "Clearing":
            return { kind: "clearing", ...value };
        case "Done":
            return {
                kind: "done",
                cleared: value.cleared,
                reference: fromWireReference(value.reference),
            };
        case "Failed":
            return {
                kind: "failed",
                cleared: value.cleared,
                error: errorCodes[value.error],
                reference: fromWireReference(value.reference),
            };
    }
}
