// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0

import type { CoinPaymentError, CoinPaymentPurseInfo } from "@parity/truapi";

export type PurseId = number;
export const MAIN_PURSE: PurseId = 0xffffffff;

/** An amount in cents. */
export type Balance = number;
export type Receivable = Uint8Array;
export type PurseInfo = CoinPaymentPurseInfo;

export interface Cheque {
    id: Receivable;
    amount: Balance;
    encryptedSecrets: Uint8Array;
}

export type CoinPaymentErr = Uncapitalize<CoinPaymentError>;

export class CoinPaymentException extends Error {
    constructor(
        readonly code: CoinPaymentErr | "cancelled",
        message: string = code,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = "CoinPaymentException";
    }
}

export interface ClearingReference {
    root: Uint8Array;
    leaves: [Uint8Array, Uint8Array][];
}

export type CoinPaymentStatus =
    | { kind: "clearing"; clearing: Balance; cleared: Balance }
    | { kind: "failed"; error: CoinPaymentErr; cleared: Balance; reference: ClearingReference }
    | { kind: "done"; cleared: Balance; reference: ClearingReference };

export interface TransmissionChannel {
    kind: "standard";
    sssTopic: Uint8Array;
}

export interface CoinPaymentSubscription {
    /** Stop observing; this does not undo work already started by the host. */
    unsubscribe(): void;
}

export interface CoinPaymentListener extends CoinPaymentSubscription {
    channel: TransmissionChannel;
}

export interface ListedPurse {
    purse: PurseId;
    info: PurseInfo;
}

/** What became of a cheque's value, in cents. */
export interface ChequeProgress {
    minting: Balance;
    claimable: Balance;
    claimed: Balance;
    returned: Balance;
}

type OnError = (error: CoinPaymentException) => void;
type OnStatus = (status: CoinPaymentStatus) => void;

export interface CoinPaymentHostApi {
    createPurse(name: string): Promise<PurseId>;
    queryPurse(purse: PurseId): Promise<PurseInfo>;
    createReceivable(into: PurseId): Promise<Receivable>;
    createCheque(from: PurseId, to: Receivable, amount: Balance): Promise<Cheque>;
    rebalancePurse(
        from: PurseId,
        to: PurseId,
        amount: Balance,
        onStatus: OnStatus,
        onError: OnError,
    ): CoinPaymentSubscription;
    deletePurse(
        target: PurseId,
        drainInto: PurseId,
        onStatus: OnStatus,
        onError: OnError,
    ): CoinPaymentSubscription;
    deposit(cheque: Cheque, onStatus: OnStatus, onError: OnError): CoinPaymentSubscription;
    refund(receivable: Receivable, onStatus: OnStatus, onError: OnError): CoinPaymentSubscription;
    /** Resolves with the handoff channel once the host has started listening. */
    listenForPayment(
        receivable: Receivable,
        onCheque: (cheque: Cheque) => void,
        onError: OnError,
        signal?: AbortSignal,
    ): Promise<CoinPaymentListener>;
    /** Requires the host binding with RFC 0017 purse listing. */
    listPurses(): Promise<ListedPurse[]>;
    /** Requires the host binding with RFC 0017 cheque cancellation. */
    cancelCheque(cheque: Cheque, onStatus: OnStatus, onError: OnError): CoinPaymentSubscription;
    /** Subscribes until no value is minting or claimable; requires the extended host binding. */
    chequeStatus(
        cheque: Cheque,
        onProgress: (progress: ChequeProgress) => void,
        onError: OnError,
    ): CoinPaymentSubscription;
}
