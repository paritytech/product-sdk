// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * What an account can send of a chain's native asset. The chain keeps an account open while
 * something holds a consumer reference on it, another asset's holding for one, and such an account
 * cannot be emptied below the existential deposit.
 */

/** The fields of a chain's `System.Account` value the rule reads. */
export interface NativeAccount {
    consumers: number;
    providers: number;
    data: { free: bigint; reserved: bigint; frozen: bigint };
}

/** Where a chain's existential deposit is read. A typed API of the chain satisfies it. */
export interface ExistentialDepositRead {
    constants: { Balances: { ExistentialDeposit(): Promise<bigint> } };
}

/** How the native an account can send is counted. */
export interface SendableNativeOptions {
    /** Hold the existential deposit back whatever the account's references say. */
    keepAlive?: boolean;
}

/**
 * The most native an account can send, as pallet-balances counts it: the free balance less the
 * larger of what a freeze holds beyond the reserved and the existential deposit. The latter only
 * while the account cannot be closed: something holds a consumer reference on it and the balance
 * is its only provider.
 */
export function sendableNative(
    account: NativeAccount,
    existentialDeposit: bigint,
    options: SendableNativeOptions = {},
): bigint {
    const { free, reserved, frozen } = account.data;
    const cannotClose = account.consumers > 0 && account.providers <= 1;
    const underFreeze = frozen > reserved ? frozen - reserved : 0n;
    const keptAlive = options.keepAlive || cannotClose ? existentialDeposit : 0n;
    const untouchable = underFreeze > keptAlive ? underFreeze : keptAlive;
    return free > untouchable ? free - untouchable : 0n;
}
