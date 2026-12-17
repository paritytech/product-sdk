// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Wrapper for the host's chat surface, backed by `truApi.chat.*`.
 *
 * `getChatManager()` returns a manager for room/bot registration, message
 * sending, and subscription to the room list and incoming actions.
 *
 * @module
 */

import { okAsync } from "neverthrow";

import type {
    ChatBotRegistrationStatus,
    HostChatActionSubscribeItem,
    HostChatCreateRoomRequest,
    HostChatCreateRoomResponse,
    HostChatRegisterBotRequest,
    HostRendererActionSubscribeItem,
    RendererNode,
    TrUApiClient,
} from "@parity/truapi";

import { getClient, subscribeAcrossResets } from "./transport.js";
import { type RenderHandler, registerRenderContext, renderFailure } from "./renderer.js";
import { fromHex, unwrapHostResult } from "./truapi.js";
import type { HostSubscription } from "./types.js";

/** Chat message payload variants and room metadata. Re-exported from `@parity/truapi`. */
export type { ChatMessageContent, ChatRoom } from "@parity/truapi";
import type { ChatMessageContent, ChatRoom } from "@parity/truapi";

/** Action received via {@link ChatManager.subscribeAction} (`{ roomId, peer, payload }`). Re-exported from `@parity/truapi`. */
export type ChatReceivedAction = HostChatActionSubscribeItem;

/**
 * Result of registering a chat room: its `status` (`"New" | "Exists"`) and the
 * `roomId` the host derived from the room's `roomIdSource`. Every later call
 * names the room with that `roomId`. Re-exported from `@parity/truapi`.
 */
export type ChatRoomRegistrationResult = HostChatCreateRoomResponse;

/** Result of registering a bot (`"New" | "Exists"`). Re-exported from `@parity/truapi`. */
export type ChatBotRegistrationResult = ChatBotRegistrationStatus;

/** Request delivered when the host needs a native tree for a stored custom message. */
export interface ChatCustomMessageRenderingRequest {
    messageId: string;
    messageType: string;
    payload: Uint8Array;
    subscribeActions(
        callback: (actionId: string, payload: Uint8Array | undefined) => void,
    ): VoidFunction;
}

/** Minimal push source: what a rendering request handler returns. */
export interface ObservableSource<Item> {
    subscribe(observer: { next?(value: Item): void; error?(error: unknown): void }): {
        unsubscribe(): void;
    };
}

/** Product callback that streams native renderer trees for one custom message. */
export type ChatCustomMessageRenderingRequestHandler = (
    request: ChatCustomMessageRenderingRequest,
) => ObservableSource<RendererNode>;

/** Registration returned by the custom-message renderer channel. */
export interface ChatCustomMessageRenderingRegistration {
    unsubscribe(): void;
}

/** Options for {@link ChatManager.sendMessage}. */
export interface ChatSendMessageOptions {
    /**
     * One line describing the message, which a host shows where it lists the
     * message rather than draws it, such as a chat list preview of a custom card.
     */
    alt?: string;
}

/**
 * Chat manager handle. Exposes room/bot registration, message sending, and
 * subscription to the room list and incoming actions.
 */
export interface ChatManager {
    registerRoom(request: HostChatCreateRoomRequest): Promise<ChatRoomRegistrationResult>;
    registerBot(request: HostChatRegisterBotRequest): Promise<ChatBotRegistrationResult>;
    sendMessage(
        roomId: string,
        payload: ChatMessageContent,
        options?: ChatSendMessageOptions,
    ): Promise<{ messageId: string }>;
    subscribeChatList(callback: (rooms: ChatRoom[]) => void): HostSubscription;
    subscribeAction(callback: (action: ChatReceivedAction) => void): HostSubscription;
    onCustomMessageRenderingRequest(
        handler: ChatCustomMessageRenderingRequestHandler,
    ): ChatCustomMessageRenderingRegistration;
}

type RendererActionListener = (actionId: string, payload: Uint8Array | undefined) => void;

interface ActionListener {
    next(action: ChatReceivedAction): void;
    interrupt?: (reason?: unknown) => void;
}

/** Build a {@link ChatManager} over a TruAPI client's `chat` domain. */
function adaptChatManager(client: TrUApiClient): ChatManager {
    const chat = client.chat;
    // Cache registrations so repeat calls don't re-prompt the host.
    const rooms = new Map<string, ChatRoomRegistrationResult>();
    const botStatus = new Map<string, ChatBotRegistrationResult>();
    const actionListeners = new Set<ActionListener>();
    const rendererActionListeners = new Map<string, Set<RendererActionListener>>();
    let actionSubscription: HostSubscription | undefined;
    let rendererActionSubscription: HostSubscription | undefined;

    const stopActionsIfUnused = () => {
        if (actionListeners.size > 0) return;
        actionSubscription?.unsubscribe();
        actionSubscription = undefined;
    };

    const ensureActionSubscription = () => {
        if (actionSubscription) return;

        actionSubscription = subscribeAcrossResets(
            () => chat.actionSubscribe(),
            (action) => {
                for (const listener of actionListeners) listener.next(action);
            },
        );
        actionSubscription.onInterrupt((reason) => {
            actionSubscription = undefined;
            for (const listener of actionListeners) listener.interrupt?.(reason);
        });
    };

    const stopRendererActionsIfUnused = () => {
        if (rendererActionListeners.size > 0) return;
        rendererActionSubscription?.unsubscribe();
        rendererActionSubscription = undefined;
    };

    const ensureRendererActionSubscription = () => {
        if (rendererActionSubscription) return;

        rendererActionSubscription = subscribeAcrossResets(
            () => client.renderer.actionSubscribe(),
            ({ context, actionId, payload }) => {
                if (context.tag !== "ChatMessage") return;
                // A button press carries an empty payload.
                const decodedPayload = payload === "0x" ? undefined : fromHex(payload);
                for (const listener of rendererActionListeners.get(context.value.messageId) ?? []) {
                    listener(actionId, decodedPayload);
                }
            },
        );
        rendererActionSubscription.onInterrupt(() => {
            rendererActionSubscription = undefined;
        });
    };

    const disposeRendererActions = () => {
        rendererActionListeners.clear();
        stopRendererActionsIfUnused();
    };

    const subscribeRendererActions = (
        messageId: string,
        callback: RendererActionListener,
    ): VoidFunction => {
        const listeners =
            rendererActionListeners.get(messageId) ?? new Set<RendererActionListener>();
        listeners.add(callback);
        rendererActionListeners.set(messageId, listeners);
        ensureRendererActionSubscription();

        return () => {
            listeners.delete(callback);
            if (listeners.size === 0) rendererActionListeners.delete(messageId);
            stopRendererActionsIfUnused();
        };
    };

    return {
        async registerRoom(request) {
            // The host replaces a room's configuration on every registration,
            // so only an identical request is answered from the cache.
            const { roomIdSource, name, icon, config } = request;
            const key = JSON.stringify([
                roomIdSource,
                name,
                icon ?? null,
                config.productSource,
                config.reactionDetails,
            ]);
            const cached = rooms.get(key);
            if (cached) return cached;
            const response = await unwrapHostResult(
                chat.createRoom(request),
                "chat registerRoom failed",
            );
            rooms.set(key, response);
            return response;
        },
        async registerBot(request) {
            const cached = botStatus.get(request.botId);
            if (cached) return cached;
            const response = await unwrapHostResult(
                chat.registerBot(request),
                "chat registerBot failed",
            );
            botStatus.set(request.botId, response.status);
            return response.status;
        },
        async sendMessage(roomId, payload, options) {
            const response = await unwrapHostResult(
                chat.postMessage({ roomId, payload, alt: options?.alt }),
                "chat sendMessage failed",
            );
            return { messageId: response.messageId };
        },
        subscribeChatList(callback) {
            return subscribeAcrossResets(
                () => chat.listSubscribe(),
                (item) => callback(item.rooms),
            );
        },
        subscribeAction(callback) {
            const listener: ActionListener = { next: callback };
            let active = true;
            actionListeners.add(listener);
            ensureActionSubscription();

            return {
                unsubscribe() {
                    if (!active) return;
                    active = false;
                    actionListeners.delete(listener);
                    stopActionsIfUnused();
                },
                onInterrupt(interrupt) {
                    listener.interrupt = interrupt;
                    return () => {
                        if (listener.interrupt === interrupt) listener.interrupt = undefined;
                    };
                },
            };
        },
        onCustomMessageRenderingRequest(handler) {
            const registration = registerRenderContext(
                client,
                "ChatMessage",
                ({ context, payload }, send, interrupt) => {
                    if (context.tag !== "ChatMessage") return;
                    const { messageId, messageType } = context.value;
                    const subscription = handler({
                        messageId,
                        messageType,
                        payload: fromHex(payload),
                        subscribeActions: (callback) =>
                            subscribeRendererActions(messageId, callback),
                    }).subscribe({
                        next: send,
                        error: (error) =>
                            interrupt(
                                renderFailure(
                                    error instanceof Error ? error.message : String(error),
                                ),
                            ),
                    });
                    return () => subscription.unsubscribe();
                },
            );

            return {
                unsubscribe() {
                    registration.unsubscribe();
                    disposeRendererActions();
                },
            };
        },
    };
}

/**
 * Get the host chat manager, backed by `truApi.chat.*`. Returns `null` when
 * running outside a host container.
 *
 * @returns The chat manager, or `null` if unavailable.
 *
 * @example
 * ```ts
 * import { getChatManager } from "@parity/product-sdk-host";
 *
 * const chat = await getChatManager();
 * if (chat) {
 *   await chat.registerBot({ botId: "echo", name: "Echo Bot", icon: "" });
 *   chat.subscribeAction((action) => { ... });
 * }
 * ```
 */
export async function getChatManager(): Promise<ChatManager | null> {
    const client = await getClient();
    if (client) return adaptChatManager(client);
    return null;
}

if (import.meta.vitest) {
    const { test, expect, vi } = import.meta.vitest;

    test("getChatManager returns null outside a container", async () => {
        expect(await getChatManager()).toBeNull();
    });

    test("registerRoom returns the host's roomId and caches only an identical request", async () => {
        const createRoom = vi.fn(() => okAsync({ status: "New" as const, roomId: "0xabc" }));
        const manager = adaptChatManager({ chat: { createRoom } } as unknown as TrUApiClient);
        const request: HostChatCreateRoomRequest = {
            roomIdSource: "lobby",
            name: "Lobby",
            icon: { tag: "Bulletin", value: "bafkreiicon" },
            config: { productSource: false, reactionDetails: false },
        };

        expect(await manager.registerRoom(request)).toEqual({ status: "New", roomId: "0xabc" });
        await manager.registerRoom({ ...request });
        expect(createRoom).toHaveBeenCalledTimes(1);

        await manager.registerRoom({
            ...request,
            config: { ...request.config, reactionDetails: true },
        });
        expect(createRoom).toHaveBeenCalledTimes(2);
    });

    test("sendMessage passes the alt to the host", async () => {
        const postMessage = vi.fn(() => okAsync({ messageId: "message-1" }));
        const manager = adaptChatManager({ chat: { postMessage } } as unknown as TrUApiClient);
        const payload: ChatMessageContent = {
            tag: "Custom",
            value: { messageType: "results", payload: "0x01" },
        };

        await manager.sendMessage("room-1", payload, { alt: "Week 12 results" });

        expect(postMessage).toHaveBeenCalledWith({
            roomId: "room-1",
            payload,
            alt: "Week 12 results",
        });
    });

    test("sendMessage without options passes no alt to the host", async () => {
        const postMessage = vi.fn(() => okAsync({ messageId: "message-1" }));
        const manager = adaptChatManager({ chat: { postMessage } } as unknown as TrUApiClient);
        const payload: ChatMessageContent = { tag: "Text", value: { text: "hi" } };

        await manager.sendMessage("room-1", payload);

        expect(postMessage).toHaveBeenCalledWith({ roomId: "room-1", payload, alt: undefined });
    });

    test("custom renderer requests decode payloads and receive message-scoped actions", () => {
        let renderHandler: RenderHandler | undefined;
        let actionObserver: ((action: HostChatActionSubscribeItem) => void) | undefined;
        let rendererActionObserver: ((action: HostRendererActionSubscribeItem) => void) | undefined;
        const stopActions = vi.fn();
        const stopRendererActions = vi.fn();
        const actionSubscribe = vi.fn(() => ({
            subscribe(observer: { next?(action: HostChatActionSubscribeItem): void }) {
                actionObserver = observer.next;
                return {
                    subscriptionId: "action-subscription",
                    unsubscribe: stopActions,
                };
            },
            [Symbol.observable]() {
                return this;
            },
        }));
        const rendererActionSubscribe = vi.fn(() => ({
            subscribe(observer: { next?(action: HostRendererActionSubscribeItem): void }) {
                rendererActionObserver = observer.next;
                return {
                    subscriptionId: "renderer-action-subscription",
                    unsubscribe: stopRendererActions,
                };
            },
            [Symbol.observable]() {
                return this;
            },
        }));
        const client = {
            chat: { actionSubscribe },
            renderer: {
                onRender(handler: RenderHandler) {
                    renderHandler = handler;
                    return { unsubscribe: () => undefined };
                },
                actionSubscribe: rendererActionSubscribe,
            },
        } as unknown as TrUApiClient;
        const manager = adaptChatManager(client);
        const receivedMessages: HostChatActionSubscribeItem[] = [];
        const receivedActions: Array<[string, Uint8Array | undefined]> = [];
        const messageSubscription = manager.subscribeAction((action) => {
            receivedMessages.push(action);
        });

        const registration = manager.onCustomMessageRenderingRequest((request) => {
            expect(request.payload).toEqual(Uint8Array.of(1, 2));
            request.subscribeActions((actionId, payload) => {
                receivedActions.push([actionId, payload]);
            });
            return {
                subscribe: () => ({ unsubscribe: () => undefined }),
            };
        });
        const context = {
            tag: "ChatMessage" as const,
            value: { roomId: "room-1", messageId: "message-1", messageType: "result" },
        };
        renderHandler?.({ context, payload: "0x0102" }, vi.fn(), vi.fn());
        const postedAction: HostChatActionSubscribeItem = {
            roomId: "room-1",
            peer: "peer-1",
            payload: {
                tag: "MessagePosted",
                value: { tag: "Text", value: { text: "!flip" } },
            },
        };
        actionObserver?.(postedAction);
        actionObserver?.({
            roomId: "room-1",
            peer: "peer-1",
            payload: {
                tag: "ActionTriggered",
                value: {
                    messageId: "message-1",
                    actionId: "host-drawn",
                    payload: "0x03",
                },
            },
        });
        rendererActionObserver?.({ context, actionId: "flip-again", payload: "0x03" });

        expect(actionSubscribe).toHaveBeenCalledOnce();
        expect(rendererActionSubscribe).toHaveBeenCalledOnce();
        expect(receivedMessages).toHaveLength(2);
        expect(receivedMessages[0]).toEqual(postedAction);
        expect(receivedActions).toEqual([["flip-again", Uint8Array.of(3)]]);
        registration.unsubscribe();
        expect(stopRendererActions).toHaveBeenCalledOnce();
        expect(stopActions).not.toHaveBeenCalled();
        messageSubscription.unsubscribe();
        expect(stopActions).toHaveBeenCalledOnce();
    });

    // The host holds actions while no stream is open, so a product that opens
    // the stream again loses none; one that passed the reset on would stop
    // hearing the user until it restarted.
    test("a connection reset reopens the action stream without interrupting listeners", async () => {
        const { emitConnectionStatus, setTruApiClient } = await import("./transport.js");
        const { ConnectionResetError, SubscriptionError } = await import("@parity/truapi");
        const observers: Array<{ error?(reason: unknown): void }> = [];
        const actionSubscribe = vi.fn(() => ({
            subscribe(observer: { error?(reason: unknown): void }) {
                observers.push(observer);
                return { subscriptionId: "action-subscription", unsubscribe() {} };
            },
        }));
        const client = { chat: { actionSubscribe } } as unknown as TrUApiClient;
        setTruApiClient(client);
        try {
            const interrupts: unknown[] = [];
            adaptChatManager(client)
                .subscribeAction(() => {})
                .onInterrupt((reason) => interrupts.push(reason));

            observers[0]?.error?.(
                new SubscriptionError("interrupted", { cause: new ConnectionResetError() }),
            );
            emitConnectionStatus("disconnected");
            emitConnectionStatus("connected");

            expect(actionSubscribe).toHaveBeenCalledTimes(2);
            expect(interrupts).toEqual([]);
        } finally {
            setTruApiClient(null);
        }
    });
}
