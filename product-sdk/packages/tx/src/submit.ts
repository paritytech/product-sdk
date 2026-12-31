// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { createLogger } from "@parity/product-sdk-logger";
import { type Result, err, normalizeError, ok } from "@parity/result";
import type { CommonSignerTxCreator } from "@polkadot-api/signers-common";
import { InvalidTxError } from "polkadot-api";

import {
    TxDispatchError,
    TxError,
    TxSigningRejectedError,
    TxTimeoutError,
    TxValidityError,
    formatDispatchError,
    formatValidityError,
    isSigningRejection,
} from "./errors.js";
import type { SubmitOptions, SubmittableTransaction, TxEvent, TxResult } from "./types.js";

const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MORTALITY_PERIOD = 256;

const log = createLogger("tx");

/**
 * Resolve Ink SDK AsyncTransaction wrappers.
 *
 * Ink SDK's `contract.send()` returns an object with a `.waited` Promise that
 * resolves to the actual transaction. This handles that transparently.
 */
async function resolveTransaction(tx: SubmittableTransaction): Promise<SubmittableTransaction> {
    if (tx.waited && typeof tx.waited.then === "function") {
        log.debug("Resolving Ink SDK AsyncTransaction");
        return tx.waited;
    }
    return tx;
}

function buildTxResult(
    event: TxEvent & { ok: boolean; block: TxResult["block"]; events: unknown[] },
): TxResult {
    return {
        txHash: event.txHash,
        ok: event.ok,
        block: event.block,
        events: event.events,
        dispatchError: "dispatchError" in event ? event.dispatchError : undefined,
    };
}

/**
 * Detect polkadot-api's `InvalidTxError` — how a *pre-inclusion* validity
 * failure (e.g. `InvalidTransaction::Payment`) reaches the subscription's
 * error channel. Its `.error` carries the decoded `TransactionValidityError`.
 * `instanceof` can miss across duplicated polkadot-api copies in the module
 * graph, so also match by the `name` its constructor sets.
 */
function isInvalidTxError(error: unknown): error is InvalidTxError {
    return (
        error instanceof InvalidTxError ||
        (error instanceof Error && error.name === "InvalidTxError" && "error" in error)
    );
}

function classifyFailure(
    event: { txHash: string; block?: TxResult["block"]; dispatchError?: unknown },
    formatted: string,
): TxError {
    // Only called on included events (best-block / finalized). A missing
    // dispatchError here is an anomalous included failure we couldn't decode —
    // NOT a pre-inclusion validity error (those arrive via InvalidTxError on the
    // subscription error channel and are surfaced as TxValidityError).
    return new TxDispatchError(
        event.dispatchError,
        event.dispatchError == null ? "no decodable dispatch error" : formatted,
        { txHash: event.txHash, block: event.block },
    );
}

/**
 * Submit a transaction and watch its lifecycle through signing, broadcasting,
 * block inclusion, and (optionally) finalization.
 *
 * @param tx - A transaction object with `createSubmitAndWatch`. Works with raw PAPI
 *   transactions and Ink SDK `AsyncTransaction` wrappers (resolved automatically).
 * @param signer - The signer to use. Can come from the Host API
 *   (`getProductAccountSigner`) or {@link createDevSigner}.
 * @param options - Submission options (waitFor, timeout, mortality, status callback, and the
 *   transaction's own options such as the asset the fee is paid in).
 * @returns A {@link Result}: `ok(TxResult)` once included/finalized, or `err(TxError)` on failure.
 *   The `err` channel carries a typed `TxError` — a `TxTimeoutError` (target state not reached
 *   within `timeoutMs`), `TxDispatchError` (on-chain dispatch failed, e.g. insufficient balance or
 *   contract revert), `TxValidityError` (pre-inclusion validity/submission failure, e.g.
 *   `InvalidTransaction::Payment` — no dispatch error exists for these), `TxSigningRejectedError`
 *   (user rejected signing), or a base `TxError` wrapping any other failure.
 */
export async function submitAndWatch(
    tx: SubmittableTransaction,
    signer: CommonSignerTxCreator,
    options?: SubmitOptions,
): Promise<Result<TxResult, TxError>> {
    const waitFor = options?.waitFor ?? "best-block";
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const mortalityPeriod = options?.mortalityPeriod ?? DEFAULT_MORTALITY_PERIOD;
    const onStatus = options?.onStatus;

    const resolvedTx = await resolveTransaction(tx);

    return new Promise<Result<TxResult, TxError>>((resolve) => {
        let settled = false;
        let subscription: { unsubscribe: () => void } | null = null;

        const timer = setTimeout(() => {
            subscription?.unsubscribe();
            if (!settled) {
                settled = true;
                onStatus?.("error");
                resolve(err(new TxTimeoutError(timeoutMs)));
            }
        }, timeoutMs);

        function teardown(): void {
            clearTimeout(timer);
            subscription?.unsubscribe();
        }

        /** Settle the outcome on the `err` channel, normalizing to a `TxError`. */
        function settleErr(error: unknown): void {
            if (settled) return;
            settled = true;
            teardown();
            onStatus?.("error");
            resolve(err(normalizeError(error, TxError)));
        }

        try {
            const observable = resolvedTx.createSubmitAndWatch(signer, {
                mortality: { mortal: true, period: mortalityPeriod },
                ...options?.txOptions,
            });

            subscription = observable.subscribe({
                next: (event: TxEvent) => {
                    switch (event.type) {
                        case "created": {
                            log.info("Transaction signed", { txHash: event.txHash });
                            onStatus?.("signing");
                            break;
                        }
                        case "broadcasted": {
                            log.info("Transaction broadcasted", { txHash: event.txHash });
                            onStatus?.("broadcasting");
                            break;
                        }
                        case "inBestBlock": {
                            if (event.ok === false) {
                                const formatted = formatDispatchError({
                                    ok: false,
                                    dispatchError: event.dispatchError,
                                });
                                log.error("Transaction failed in best block", {
                                    formatted,
                                    block: event.block,
                                });
                                settleErr(classifyFailure(event, formatted));
                                return;
                            }

                            log.info("Transaction in best block", { block: event.block });
                            onStatus?.("in-block");

                            if (
                                waitFor === "best-block" &&
                                event.ok === true &&
                                event.block &&
                                event.events
                            ) {
                                // Resolve the Promise but keep the subscription alive so we can
                                // detect reorgs (finalized event with ok=false after best-block ok=true).
                                // Only clear the timer since the consumer has their result.
                                settled = true;
                                clearTimeout(timer);
                                resolve(
                                    ok(
                                        buildTxResult(
                                            event as TxEvent & {
                                                ok: boolean;
                                                block: TxResult["block"];
                                                events: unknown[];
                                            },
                                        ),
                                    ),
                                );
                            }
                            break;
                        }
                        case "finalized": {
                            log.info("Transaction finalized", { ok: event.ok, block: event.block });

                            if (!event.ok) {
                                const formatted = formatDispatchError({
                                    ok: false,
                                    dispatchError: event.dispatchError,
                                });

                                if (settled) {
                                    // Already resolved at best-block but finalized shows failure
                                    // due to a chain reorganization. We can only log since the
                                    // Promise is already resolved.
                                    log.warn(
                                        "Transaction failed after being in best block (reorg). " +
                                            "The consumer received a success result that is no longer valid.",
                                        { formatted, block: event.block },
                                    );
                                } else {
                                    settleErr(classifyFailure(event, formatted));
                                }
                                subscription?.unsubscribe();
                                return;
                            }

                            onStatus?.("finalized");

                            if (!settled) {
                                settled = true;
                                teardown();
                                resolve(ok(buildTxResult(event)));
                            } else {
                                // Already resolved at best-block, finalization confirmed success.
                                subscription?.unsubscribe();
                            }
                            break;
                        }
                    }
                },
                error: (subErr: Error) => {
                    log.error("Transaction subscription error", { error: subErr.message });

                    if (isInvalidTxError(subErr)) {
                        // Pre-inclusion validity failure: PAPI rejects the
                        // subscription with an InvalidTxError whose `.error`
                        // holds the decoded reason (e.g. Invalid.Payment) —
                        // surface it typed instead of as an opaque TxError.
                        settleErr(
                            new TxValidityError(subErr.error, formatValidityError(subErr.error)),
                        );
                    } else if (isSigningRejection(subErr)) {
                        settleErr(new TxSigningRejectedError());
                    } else {
                        settleErr(subErr);
                    }
                },
            });
        } catch (caughtErr) {
            log.error("Failed to start transaction", { error: (caughtErr as Error).message });
            teardown();

            if (isSigningRejection(caughtErr)) {
                settleErr(new TxSigningRejectedError());
            } else {
                settleErr(caughtErr);
            }
        }
    });
}

if (import.meta.vitest) {
    const { describe, test, expect, vi, beforeEach } = import.meta.vitest;
    const { configure } = await import("@parity/product-sdk-logger");

    // Silence logger during tests
    beforeEach(() => {
        configure({ handler: () => {} });
    });

    type MockSubscribeHandlers = {
        next: (event: TxEvent) => void;
        error: (error: Error) => void;
    };

    function createMockTx(
        emitFn: (handlers: MockSubscribeHandlers) => void,
    ): SubmittableTransaction {
        return {
            createSubmitAndWatch: (_signer: CommonSignerTxCreator, _options?: unknown) => ({
                subscribe: (handlers: MockSubscribeHandlers) => {
                    const unsub = vi.fn();
                    // Emit events asynchronously so the subscription is returned first
                    queueMicrotask(() => emitFn(handlers));
                    return { unsubscribe: unsub };
                },
            }),
        };
    }

    const mockSigner = {} as CommonSignerTxCreator;

    const signedEvent: TxEvent = { type: "created", txHash: "0xabc" };
    const broadcastedEvent: TxEvent = { type: "broadcasted", txHash: "0xabc" };
    const bestBlockOk: TxEvent = {
        type: "inBestBlock",
        txHash: "0xabc",
        ok: true,
        events: [{ id: 1 }],
        block: { hash: "0xblock1", number: 100, index: 0 },
    };
    const bestBlockFail: TxEvent = {
        type: "inBestBlock",
        txHash: "0xabc",
        ok: false,
        events: [],
        block: { hash: "0xblock1", number: 100, index: 0 },
        dispatchError: {
            type: "Module",
            value: { type: "Balances", value: { type: "InsufficientBalance" } },
        },
    };
    const finalizedOk: TxEvent = {
        type: "finalized",
        txHash: "0xabc",
        ok: true,
        events: [{ id: 1 }],
        block: { hash: "0xblock2", number: 101, index: 0 },
    };
    const finalizedFail: TxEvent = {
        type: "finalized",
        txHash: "0xabc",
        ok: false,
        events: [],
        block: { hash: "0xblock2", number: 101, index: 0 },
        dispatchError: { type: "BadOrigin" },
    };

    describe("submitAndWatch", () => {
        test("resolves ok at best-block by default", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(broadcastedEvent);
                h.next(bestBlockOk);
                h.next(finalizedOk);
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value.block.number).toBe(100);
        });

        test("resolves ok at finalized when configured", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(bestBlockOk);
                h.next(finalizedOk);
            });
            const result = await submitAndWatch(tx, mockSigner, { waitFor: "finalized" });
            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value.block.number).toBe(101);
        });

        test("returns err(TxDispatchError) on best-block failure", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(bestBlockFail);
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(TxDispatchError);
        });

        test("returns err(TxDispatchError) on finalized failure", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(finalizedFail);
            });
            const result = await submitAndWatch(tx, mockSigner, { waitFor: "finalized" });
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(TxDispatchError);
        });

        test("a failed dispatch carries the transaction's hash and the block it failed in", async () => {
            const inBestBlock = await submitAndWatch(
                createMockTx((h) => h.next(bestBlockFail)),
                mockSigner,
            );
            expect(inBestBlock).toMatchObject({
                ok: false,
                error: { txHash: "0xabc", block: { hash: "0xblock1", number: 100, index: 0 } },
            });
            const finalized = await submitAndWatch(
                createMockTx((h) => h.next(finalizedFail)),
                mockSigner,
                { waitFor: "finalized" },
            );
            expect(finalized).toMatchObject({
                ok: false,
                error: { txHash: "0xabc", block: { hash: "0xblock2", number: 101, index: 0 } },
            });
        });

        test("returns err(TxValidityError) when PAPI rejects with InvalidTxError (pre-inclusion)", async () => {
            // The real pre-inclusion path: PAPI errors the subscription with
            // an InvalidTxError carrying the decoded TransactionValidityError.
            const payload = { type: "Invalid", value: { type: "Payment" } };
            const tx = createMockTx((h) => {
                h.error(new InvalidTxError(payload));
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxValidityError);
                const validityError = result.error as TxValidityError;
                expect(validityError.reason).toBe(payload);
                expect(validityError.formatted).toBe("Invalid.Payment");
                expect(validityError.message).toBe(
                    "Transaction failed before inclusion: Invalid.Payment",
                );
            }
        });

        test("returns err(TxDispatchError) on best-block failure without dispatchError", async () => {
            const failedEvent = { ...bestBlockFail, dispatchError: undefined } as TxEvent;
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(failedEvent);
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxDispatchError);
                // Pin the exact message: a placeholder `formatted` here must
                // not double up with the class's own prefix.
                expect(result.error.message).toBe(
                    "Transaction dispatch failed: no decodable dispatch error",
                );
            }
        });

        test("returns err(TxDispatchError) on finalized failure without dispatchError", async () => {
            const failedEvent = { ...finalizedFail, dispatchError: undefined } as TxEvent;
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(failedEvent);
            });
            const result = await submitAndWatch(tx, mockSigner, { waitFor: "finalized" });
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxDispatchError);
                expect(result.error.message).toBe(
                    "Transaction dispatch failed: no decodable dispatch error",
                );
            }
        });

        test("returns err(TxTimeoutError) after timeout", async () => {
            const tx = createMockTx(() => {
                // Never emits any events - tx hangs forever
            });
            const result = await submitAndWatch(tx, mockSigner, { timeoutMs: 50 });
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxTimeoutError);
                expect((result.error as TxTimeoutError).timeoutMs).toBe(50);
            }
        });

        test("calls onStatus callbacks in order", async () => {
            const statuses: string[] = [];
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(broadcastedEvent);
                h.next(bestBlockOk);
            });
            await submitAndWatch(tx, mockSigner, {
                onStatus: (s) => statuses.push(s),
            });
            expect(statuses).toEqual(["signing", "broadcasting", "in-block"]);
        });

        test("resolves Ink SDK AsyncTransaction", async () => {
            const innerTx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(bestBlockOk);
            });
            const wrappedTx: SubmittableTransaction = {
                createSubmitAndWatch: () => {
                    throw new Error("Should not be called on outer tx");
                },
                waited: Promise.resolve(innerTx),
            };
            const result = await submitAndWatch(wrappedTx, mockSigner);
            expect(result.ok).toBe(true);
        });

        test("passes mortality options", async () => {
            let capturedOptions: unknown;
            const tx: SubmittableTransaction = {
                createSubmitAndWatch: (_signer: CommonSignerTxCreator, options?: unknown) => {
                    capturedOptions = options;
                    return {
                        subscribe: (handlers: MockSubscribeHandlers) => {
                            queueMicrotask(() => {
                                handlers.next(signedEvent);
                                handlers.next(bestBlockOk);
                            });
                            return { unsubscribe: vi.fn() };
                        },
                    };
                },
            };
            await submitAndWatch(tx, mockSigner, { mortalityPeriod: 512 });
            expect(capturedOptions).toEqual({ mortality: { mortal: true, period: 512 } });
        });

        /** The options the transaction is handed when `submitAndWatch` is called with `options`. */
        async function handedToTransaction(options: SubmitOptions): Promise<unknown> {
            let handed: unknown;
            const tx: SubmittableTransaction = {
                createSubmitAndWatch: (_signer: CommonSignerTxCreator, given?: unknown) => {
                    handed = given;
                    return {
                        subscribe: (handlers: MockSubscribeHandlers) => {
                            queueMicrotask(() => handlers.next(bestBlockOk));
                            return { unsubscribe: vi.fn() };
                        },
                    };
                },
            };
            await submitAndWatch(tx, mockSigner, options);
            return handed;
        }

        test("hands txOptions to the transaction beside the mortality", async () => {
            const asset = { parents: 0, interior: { type: "Here" } };
            expect(await handedToTransaction({ txOptions: { asset, nonce: 7 } })).toEqual({
                mortality: { mortal: true, period: 256 },
                asset,
                nonce: 7,
            });
        });

        test("a mortality in txOptions replaces the one mortalityPeriod sets", async () => {
            const mortality = { mortal: true, period: 64, at: { hash: "0xf1", number: 90 } };
            expect(
                await handedToTransaction({ mortalityPeriod: 512, txOptions: { mortality } }),
            ).toEqual({ mortality });
        });

        test("wraps signing rejection in TxSigningRejectedError", async () => {
            const tx = createMockTx((h) => {
                h.error(new Error("User rejected the request"));
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.error).toBeInstanceOf(TxSigningRejectedError);
        });

        test("skips notInBestBlock", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next({
                    type: "notInBestBlock",
                    txHash: "0xabc",
                });
                h.next(bestBlockOk);
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(true);
        });

        test("returns err wrapping the original error for non-rejection Observable errors", async () => {
            const tx = createMockTx((h) => {
                h.error(new Error("WebSocket disconnected"));
            });
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxError);
                expect(result.error.message).toBe("WebSocket disconnected");
                expect(result.error).not.toBeInstanceOf(TxSigningRejectedError);
            }
        });

        test("returns err wrapping a synchronous throw from createSubmitAndWatch", async () => {
            const tx: SubmittableTransaction = {
                createSubmitAndWatch: () => {
                    throw new Error("Signer not available");
                },
            };
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.error).toBeInstanceOf(TxError);
                expect(result.error.message).toBe("Signer not available");
            }
        });

        test("calls onStatus error on dispatch failure", async () => {
            const statuses: string[] = [];
            const tx = createMockTx((h) => {
                h.next(bestBlockFail);
            });
            await submitAndWatch(tx, mockSigner, {
                onStatus: (s) => statuses.push(s),
            }).catch(() => {});
            expect(statuses).toContain("error");
        });

        test("logs warning on reorg (best-block ok, finalized fail)", async () => {
            const warnings: unknown[] = [];
            const { configure: configureLogs } = await import("@parity/product-sdk-logger");
            configureLogs({
                level: "debug",
                handler: (entry) => {
                    if (entry.level === "warn") warnings.push(entry.message);
                },
            });

            const tx = createMockTx((h) => {
                h.next(signedEvent);
                h.next(bestBlockOk);
                // Finalized says the tx actually failed (reorg)
                h.next(finalizedFail);
            });

            // Should resolve at best-block (success)
            const result = await submitAndWatch(tx, mockSigner);
            expect(result.ok).toBe(true);

            // Give the finalized event time to fire and log
            await new Promise((r) => setTimeout(r, 10));

            expect(warnings.some((w) => typeof w === "string" && w.includes("reorg"))).toBe(true);

            // Restore silent handler
            configureLogs({ handler: () => {} });
        });

        test("does not resolve when inBestBlock ok is undefined", async () => {
            const tx = createMockTx((h) => {
                h.next(signedEvent);
                // ok is undefined (not explicitly true or false)
                h.next({
                    type: "inBestBlock",
                    txHash: "0xabc",
                    events: [{ id: 1 }],
                    block: { hash: "0xblock1", number: 100, index: 0 },
                    // ok intentionally omitted
                } as TxEvent);
                // Should only resolve when finalized
                h.next(finalizedOk);
            });

            const result = await submitAndWatch(tx, mockSigner);
            // Should resolve from finalized, not best-block (since ok was undefined)
            expect(result.ok).toBe(true);
            if (result.ok) expect(result.value.block.number).toBe(101);
        });
    });
}
