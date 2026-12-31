// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * @parity/product-sdk-host — Detect and talk to the Polkadot Desktop/Mobile host container.
 *
 * Use `isInsideContainer` to branch behavior when running embedded vs. standalone,
 * and `getHostLocalStorage`, `getHostProvider`, and `getStatementStore` to reach
 * the storage, signer, and statement-store APIs the host injects.
 *
 * @packageDocumentation
 */
export {
    isInsideContainer,
    isInsideContainerSync,
    getHostLocalStorage,
    createHostLocalStorage,
    getHostProvider,
    getStatementStore,
    ChainNotSupportedError,
} from "./container.js";
export type {
    HostLocalStorage,
    HostStatementStore,
    HostSubscription,
    ProductAccountId,
    SignedStatement,
    Statement,
    StatementProof,
    StatementTopicFilter,
    StatementsPage,
    Topic,
} from "./types.js";
export { BULLETIN_RPCS, DEFAULT_BULLETIN_ENDPOINT } from "./chains.js";

// TruAPI - @parity/truapi client accessor + convenience wrappers.
export {
    getTruApi,
    getPreimageManager,
    createHostPreimageManager,
    requestResourceAllocation,
    createProofAuthorized,
    // Brands a product identifier for the wire shapes that take a `ProductId`
    // (e.g. an `NftPurseRead` permission's `Product` owner).
    asProductId,
    // Hex helpers
    toHex,
    fromHex,
} from "./truapi.js";
export type {
    TruApi,
    HexString,
    PreimageManager,
    ResultAsync,
    AllocatableResource,
    AllocationOutcome,
    ProductId,
    RemotePermission,
} from "./truapi.js";

// Host chain discovery.
export { getHostChainInfo } from "./chain-discovery.js";
export type { HostChainDiscovery, HostChainIdentifier } from "./chain-discovery.js";

// Host-channel connection status — the transport's own signal. Distinct from
// @parity/product-sdk-signer's ConnectionStatus, which tracks a signer provider.
export { subscribeConnectionStatus } from "./transport.js";
export type { HostConnectionStatus } from "./transport.js";

// Result type + typed host errors (the throw→Result boundary)
export { ok, err } from "./result.js";
export type { Result } from "./result.js";
export { type SdkError, isSdkError } from "@parity/product-sdk-errors";
export {
    HostError,
    HostUnavailableError,
    HostCallFailedError,
    HostResponseDecodeError,
    HostTimeoutError,
    isHostError,
    formatHostError,
    hostErrorName,
} from "./errors.js";
export type { HostErrorPayload } from "./errors.js";

// Accounts — host wallet accounts, product accounts, Ring VRF, and signers.
export { getAccountsProvider, findRingVrfKeyHandle } from "./accounts.js";
export { createHostTxCreator } from "./tx-creator.js";
export type { HostTxExtension, HostTxRequest } from "./tx-creator.js";
export type {
    AccountsProvider,
    WithDecodeError,
    DerivationIndex,
    HostAccount,
    HostSignerOptions,
    ProductAccount,
    ProductAccountLookup,
    ContextualAlias,
    ProductProofContext,
    RegisteredRingVrfKey,
    RingLocation,
    RingVRFProof,
    RingVrfKeyDisclosure,
    RingVrfKeyHandle,
    RingVrfPublicKey,
    VrfSignature,
    VrfTranscriptItem,
} from "./accounts.js";

// Higher-level permission wrappers
export { requestPermission, requestDevicePermission } from "./permissions.js";
export type { DevicePermissionKind, RemotePermissionItem } from "./permissions.js";

// Theme provider
export { getThemeProvider } from "./theme.js";
export type { ThemeMode, ThemeName, ThemeProvider, ThemeVariant } from "./theme.js";

// Locale provider
export { getLocaleProvider } from "./locale.js";
export type { LocaleInfo, LocaleProvider } from "./locale.js";

// Entropy derivation (RFC-0007)
export { deriveEntropy } from "./entropy.js";

// Chat
export { getChatManager } from "./chat.js";
export type {
    ChatManager,
    ChatMessageContent,
    ChatReceivedAction,
    ChatRoom,
    ChatRoomRegistrationResult,
    ChatBotRegistrationResult,
    ChatCustomMessageRenderingRequest,
    ChatCustomMessageRenderingRequestHandler,
    ChatCustomMessageRenderingRegistration,
    ChatSendMessageOptions,
} from "./chat.js";

// Renderer (the shared `onRender` slot)
export { getRendererManager, registerRenderContext, renderFailure } from "./renderer.js";
export type {
    RenderCleanup,
    RenderContextTag,
    RendererManager,
    RenderFailure,
    RenderHandler,
    RenderRegistration,
} from "./renderer.js";

// Pocket
export { getPocketManager } from "./pocket.js";
export type {
    CardCleanup,
    CardDrawHandler,
    CardDrawRegistration,
    PocketCard,
    PocketCardAction,
    PocketManager,
} from "./pocket.js";

// Payments (RFC-0006)
export { getPaymentManager, newPaymentId } from "./payments.js";
export type { PaymentManager, PaymentRequest, TopUpRequest } from "./payments.js";
export type {
    HostPaymentBalanceSubscribeItem,
    HostPaymentStatusSubscribeItem,
    HostPaymentTopUpStatusSubscribeItem,
    PaymentTopUpSource,
} from "@parity/truapi";

// NFT purses
export {
    deriveRefundIdempotencyKey,
    deriveRevokeIdempotencyKey,
    getNftPurseManager,
    isNftPurseOperationFinished,
    MAIN_NFT_PURSE_ID,
    NFT_PURSE_MAX_ITEMS_PER_CALL,
    NFT_PURSE_MAX_NAME_BYTES,
    NFT_PURSE_MAX_PAGE_SIZE,
} from "./nft-purses.js";
export type { FinishedNftPurseStatus, NftPurseManager } from "./nft-purses.js";
export type {
    HostNftPurseCreateChequeRequest,
    HostNftPurseCreateItemsRequest,
    HostNftPurseCreatePurseRequest,
    HostNftPurseCreateReceiveKeyRequest,
    HostNftPurseDepositRequest,
    HostNftPurseListPursesRequest,
    HostNftPurseListenOneTimePaymentItem,
    HostNftPurseListenOneTimePaymentRequest,
    HostNftPurseListenPaymentInboxItem,
    HostNftPurseListenPaymentInboxRequest,
    HostNftPurseObserveOperationStatusRequest,
    HostNftPurseQueryPurseRequest,
    HostNftPurseRebalancePurseRequest,
    HostNftPurseRefundRequest,
    HostNftPurseRefundResponse,
    HostNftPurseRevokeChequeRequest,
    HostNftPurseTransferItemRequest,
    NftPurseCheque,
    NftPurseChequeDestination,
    NftPurseChequeId,
    NftPurseChequeRecipient,
    NftPurseClearedItem,
    NftPurseClearingReference,
    NftPurseFailedItem,
    NftPurseFailureReason,
    NftPurseId,
    NftPurseIdempotencyKey,
    NftPurseInfoPage,
    NftPurseItemKey,
    NftPurseOwner,
    NftPursePaymentTransmissionChannel,
    NftPursePurse,
    NftPurseReceiveKey,
    NftPurseStatus,
    X25519PublicKey,
} from "@parity/truapi";

// Notifications
export { getNotificationManager } from "./notifications.js";
export type {
    NotificationManager,
    NotificationId,
    PushNotificationInput,
    PushNotificationError,
} from "./notifications.js";

// Deep-link navigation
export { navigateTo } from "./navigation.js";

// Feature / chain support probes
export { featureSupported, isChainSupported } from "./features.js";
export type { Feature } from "./features.js";

// Chain spec lookups
export { getChainSpec } from "./chain-spec.js";
export type { ChainSpec, ChainProperties } from "./chain-spec.js";

// Transaction broadcast lifecycle
export { broadcastTransaction, stopTransaction } from "./chain-transaction.js";

// Peer-to-peer media rooms (MoQ-over-iroh)
export {
    p2pStatus,
    createRoom,
    joinRoom,
    leaveRoom,
    mediaEndpoint,
    publish as p2pPublish,
    unpublish as p2pUnpublish,
    roomEvents,
} from "./p2p.js";
export type {
    P2pStatus,
    P2pRoom,
    P2pRoomOptions,
    P2pDirections,
    P2pEndpoint,
    P2pRoomEvent,
    P2pError,
    P2pFailure,
} from "./p2p.js";
