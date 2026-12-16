// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0

import {
    CoinPaymentClient,
    MESSAGE_TYPE_INTERRUPT,
    MESSAGE_TYPE_RECEIVE,
    MESSAGE_TYPE_RESPONSE,
    MESSAGE_TYPE_STOP,
    ResultAsync,
    VersionedHostCoinPaymentCreatePurseError,
    VersionedHostCoinPaymentCreatePurseRequest,
    VersionedHostCoinPaymentCreatePurseResponse,
    VersionedHostCoinPaymentDepositItem,
    VersionedHostCoinPaymentDepositRequest,
    VersionedHostCoinPaymentListenForError,
    VersionedHostCoinPaymentListenForItem,
    VersionedHostCoinPaymentListenForRequest,
    VersionedHostCoinPaymentQueryPurseError,
    VersionedHostCoinPaymentQueryPurseRequest,
    VersionedHostCoinPaymentQueryPurseResponse,
    VersionedHostCoinPaymentRefundError,
    VersionedHostCoinPaymentRefundRequest,
    createTransport,
    decodeWireMessage,
    encodeWireMessage,
    scale,
    type CoinPaymentStatus as WireStatus,
    type HexString,
    type ObservableLike,
    type ProtocolMessage,
} from "@parity/truapi";
import { expect, test, vi } from "vitest";
import {
    CoinPaymentException,
    createCoinPaymentClient,
    type ChequeProgress,
    type CoinPaymentStatus,
    type TruApiCoinPayment,
} from "./index.js";

const id: HexString = `0x${"01".repeat(32)}`;
const topic: HexString = `0x${"42".repeat(32)}`;
const root: HexString = `0x${"12".repeat(32)}`;
const receivable = new Uint8Array(32).fill(1);
const wireCheque = { id, amount: 154, encryptedSecrets: "0x0012ff" as const };
const cheque = { id: receivable, amount: 154, encryptedSecrets: Uint8Array.of(0, 18, 255) };
const reference = { root, leaves: [[id, topic] as [HexString, HexString]] };

function pipe(onSend?: (frame: ProtocolMessage, reply: Reply) => void) {
    let inbound: ((bytes: Uint8Array) => void) | undefined;
    const sent: ProtocolMessage[] = [];
    const reply: Reply = (frame, messageType, value) => {
        const encoded = encodeWireMessage({
            requestId: frame.requestId,
            payload: { ...frame.payload, messageType, value },
        });
        if (encoded.isErr()) throw encoded.error;
        inbound?.(encoded.value);
    };
    const transport = createTransport(
        {
            subscribe(callback) {
                inbound = callback;
                return () => {
                    inbound = undefined;
                };
            },
            postMessage(bytes) {
                const frame = decodeWireMessage(bytes);
                if (frame.isErr()) throw frame.error;
                sent.push(frame.value);
                if (frame.value.payload.messageType !== MESSAGE_TYPE_STOP)
                    onSend?.(frame.value, reply);
            },
            dispose() {
                inbound = undefined;
            },
        },
        { requestTimeoutMs: 100 },
    );
    return { sent, reply, transport, binding: new CoinPaymentClient(transport) };
}

type Reply = (frame: ProtocolMessage, messageType: number, value: Uint8Array) => void;

function sendChannel(start: ProtocolMessage, reply: Reply) {
    reply(
        start,
        MESSAGE_TYPE_RECEIVE,
        VersionedHostCoinPaymentListenForItem.enc({
            tag: "V1",
            value: { tag: "Channel", value: { tag: "Standard", value: { sssTopic: topic } } },
        }),
    );
}

function sendCheque(start: ProtocolMessage, reply: Reply) {
    reply(
        start,
        MESSAGE_TYPE_RECEIVE,
        VersionedHostCoinPaymentListenForItem.enc({
            tag: "V1",
            value: { tag: "Cheque", value: wireCheque },
        }),
    );
}

test("decodes purse metadata without losing u64 precision and rejects a versioned domain error", async () => {
    const created = 2n ** 60n + 3n;
    const info = { name: "Till", created, creator: "merchant.test", balance: 1_050 };
    const { binding } = pipe((frame, reply) => {
        if (frame.payload.methodId === 0) {
            const request = VersionedHostCoinPaymentCreatePurseRequest.dec(
                frame.payload.value,
            ).value;
            const codec = scale.Result(
                VersionedHostCoinPaymentCreatePurseResponse,
                scale.CallError(VersionedHostCoinPaymentCreatePurseError),
            );
            reply(
                frame,
                MESSAGE_TYPE_RESPONSE,
                codec.enc(
                    request.name === "Till"
                        ? { success: true, value: { tag: "V1", value: { purse: 17 } } }
                        : { success: false, value: { tag: "Denied" } },
                ),
            );
        } else {
            const codec = scale.Result(
                VersionedHostCoinPaymentQueryPurseResponse,
                scale.CallError(VersionedHostCoinPaymentQueryPurseError),
            );
            // A successful or refused query depends on the purse id reaching the host.
            const { purse } = VersionedHostCoinPaymentQueryPurseRequest.dec(
                frame.payload.value,
            ).value;
            reply(
                frame,
                MESSAGE_TYPE_RESPONSE,
                codec.enc(
                    purse === 17
                        ? { success: true, value: { tag: "V1", value: { info } } }
                        : {
                              success: false,
                              value: {
                                  tag: "Domain",
                                  value: { tag: "V1", value: "PurseNotFound" },
                              },
                          },
                ),
            );
        }
    });
    const api = createCoinPaymentClient({ truapi: { coinPayment: binding } });

    await expect(api.createPurse("Till")).resolves.toBe(17);
    await expect(api.createPurse("Other")).rejects.toMatchObject({ code: "denied" });
    await expect(api.queryPurse(17)).resolves.toEqual(info);
    await expect(api.queryPurse(18)).rejects.toMatchObject({ code: "purseNotFound" });
});

test("keeps the Channel acknowledgement and first cheque when the host emits both synchronously", async () => {
    const { binding, sent, reply } = pipe((frame, reply) => {
        const request = VersionedHostCoinPaymentListenForRequest.dec(frame.payload.value).value;
        expect(request.receivable).toBe(id);
        sendChannel(frame, reply);
        sendCheque(frame, reply);
    });
    const api = createCoinPaymentClient({ truapi: binding });
    const onCheque = vi.fn();
    const onError = vi.fn();
    const listener = await api.listenForPayment(receivable, onCheque, onError);

    expect(listener.channel).toEqual({ kind: "standard", sssTopic: new Uint8Array(32).fill(66) });
    expect(onCheque).toHaveBeenCalledExactlyOnceWith(cheque);
    listener.unsubscribe();
    listener.unsubscribe();
    sendCheque(sent[0], reply);
    expect(onCheque).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(sent.map(({ payload }) => payload.messageType)).toEqual([0, MESSAGE_TYPE_STOP]);
});

test("rejects listener setup on a framework Unsupported error without publishing a channel", async () => {
    const interrupt = scale.Result(
        scale._void,
        scale.CallError(VersionedHostCoinPaymentListenForError),
    );
    const { binding } = pipe((frame, reply) =>
        reply(
            frame,
            MESSAGE_TYPE_INTERRUPT,
            interrupt.enc({ success: false, value: { tag: "Unsupported" } }),
        ),
    );
    const onCheque = vi.fn();
    const onError = vi.fn();
    const setup = createCoinPaymentClient({ truapi: binding }).listenForPayment(
        receivable,
        onCheque,
        onError,
    );

    await expect(setup).rejects.toMatchObject({ code: "userAgentCapabilityUnavailable" });
    expect(onCheque).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
});

test("cancels a pending listener even when the host has not acknowledged it", async () => {
    const { binding, sent, reply } = pipe();
    const controller = new AbortController();
    const onCheque = vi.fn();
    const onError = vi.fn();
    const setup = createCoinPaymentClient({ truapi: binding }).listenForPayment(
        receivable,
        onCheque,
        onError,
        controller.signal,
    );
    controller.abort();
    sendChannel(sent[0], reply);
    sendCheque(sent[0], reply);

    await expect(setup).rejects.toMatchObject({ code: "cancelled" });
    expect(onCheque).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(sent.map(({ payload }) => payload.messageType)).toEqual([0, MESSAGE_TYPE_STOP]);
});

test("reports a listener's disconnect after setup through the error callback", async () => {
    const { binding, transport } = pipe(sendChannel);
    const onError = vi.fn();
    const api = createCoinPaymentClient({ truapi: binding });
    await api.listenForPayment(receivable, vi.fn(), onError);
    transport.dispose();

    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "internal" }));
    const error = onError.mock.calls[0][0];
    expect(error.cause).toBeInstanceOf(Error);
});

test("delivers synchronous partial clearing and a terminal failed status with receipt bytes, then stops", () => {
    const { binding, sent } = pipe((frame, reply) => {
        const request = VersionedHostCoinPaymentDepositRequest.dec(frame.payload.value).value;
        expect(request.cheque).toEqual(wireCheque);
        for (const item of [
            { tag: "Clearing", value: { cleared: 23, clearing: 131 } },
            { tag: "Failed", value: { error: "SnipedCoins", cleared: 23, reference } },
            { tag: "Done", value: { cleared: 154, reference } },
        ] as const) {
            reply(
                frame,
                MESSAGE_TYPE_RECEIVE,
                VersionedHostCoinPaymentDepositItem.enc({ tag: "V1", value: item }),
            );
        }
    });
    const onError = vi.fn();
    const statuses: CoinPaymentStatus[] = [];
    const api = createCoinPaymentClient({ truapi: binding });
    api.deposit(cheque, (status) => statuses.push(status), onError).unsubscribe();

    expect(statuses).toEqual([
        { kind: "clearing", cleared: 23, clearing: 131 },
        {
            kind: "failed",
            error: "snipedCoins",
            cleared: 23,
            reference: {
                root: new Uint8Array(32).fill(18),
                leaves: [[receivable, new Uint8Array(32).fill(66)]],
            },
        },
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(sent.map(({ payload }) => payload.messageType)).toEqual([0, MESSAGE_TYPE_STOP]);
});

test("surfaces normal completion without a final refund status as failure, not success or a hang", () => {
    const interrupt = scale.Result(
        scale._void,
        scale.CallError(VersionedHostCoinPaymentRefundError),
    );
    const { binding } = pipe((frame, reply) => {
        const request = VersionedHostCoinPaymentRefundRequest.dec(frame.payload.value).value;
        expect(request.receivable).toBe(id);
        reply(frame, MESSAGE_TYPE_INTERRUPT, interrupt.enc({ success: true, value: undefined }));
    });
    const onStatus = vi.fn();
    const onError = vi.fn();
    createCoinPaymentClient({ truapi: binding }).refund(receivable, onStatus, onError);

    expect(onStatus).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: "internal" }));
});

function synchronousItem<T>(item: T, unsubscribe: () => void): ObservableLike<T> {
    const stream: ObservableLike<T> = {
        subscribe(observer) {
            observer?.next?.(item);
            return { subscriptionId: "synchronous-item", unsubscribe };
        },
        [Symbol.observable]() {
            return stream;
        },
    };
    return stream;
}

test("only offers usable purse listing and cheque operations through injected extended bindings", async () => {
    const { binding } = pipe();
    const base = createCoinPaymentClient({ truapi: binding });
    await expect(base.listPurses()).rejects.toMatchObject({
        code: "userAgentCapabilityUnavailable",
    });
    const unavailable = vi.fn();
    base.cancelCheque(cheque, vi.fn(), unavailable);
    expect(unavailable).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
            code: "userAgentCapabilityUnavailable",
        }),
    );

    const info = { name: "Till", created: 7n, creator: "merchant.test", balance: 800 };
    const progress = { minting: 0, claimable: 0, claimed: 23, returned: 131 };
    const stopProgress = vi.fn();
    const stopCancellation = vi.fn();
    const listPurses: NonNullable<TruApiCoinPayment["listPurses"]> = () =>
        ResultAsync.fromSafePromise(Promise.resolve({ purses: [{ purse: 17, info }] }));
    const chequeStatus: NonNullable<TruApiCoinPayment["chequeStatus"]> = ({ request }) => {
        expect(request.cheque).toEqual(wireCheque);
        return synchronousItem<ChequeProgress>(progress, stopProgress);
    };
    const cancelCheque: NonNullable<TruApiCoinPayment["cancelCheque"]> = ({ request }) => {
        expect(request.cheque).toEqual(wireCheque);
        return synchronousItem<WireStatus>(
            { tag: "Done", value: { cleared: 154, reference } },
            stopCancellation,
        );
    };
    const extended = createCoinPaymentClient({
        truapi: Object.assign(binding, { listPurses, chequeStatus, cancelCheque }),
    });
    await expect(extended.listPurses()).resolves.toEqual([{ purse: 17, info }]);
    const onProgress = vi.fn();
    const onStatus = vi.fn();
    const onError = vi.fn();
    extended.chequeStatus(cheque, onProgress, onError);
    extended.cancelCheque(cheque, onStatus, onError);
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(progress);
    expect(onStatus).toHaveBeenCalledExactlyOnceWith({
        kind: "done",
        cleared: 154,
        reference: {
            root: new Uint8Array(32).fill(18),
            leaves: [[receivable, new Uint8Array(32).fill(66)]],
        },
    });
    expect(stopProgress).toHaveBeenCalledTimes(1);
    expect(stopCancellation).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
});

test("reports a missing injected host as unavailable", () => {
    expect(() => createCoinPaymentClient({ truapi: undefined })).toThrow(CoinPaymentException);
});
