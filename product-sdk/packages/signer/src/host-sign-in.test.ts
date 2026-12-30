// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type AccountsProvider, HostProvider } from "./providers/host.js";
import { SignerManager } from "./signer-manager.js";
import type { ConnectionStatus, SignerAccount } from "./types.js";

type HostStatus = "Connected" | "Disconnected";

/**
 * An accounts provider over a host session the test signs in and out of. Like
 * the host, each status subscription is sent the current status first, as a
 * message that arrives after the subscribe call returns; and a product account
 * request while signed out is refused with `NotConnected`. A first status of
 * `Connected` makes the provider fetch the account once more after `connect()`.
 */
function hostSession(initial: HostStatus = "Connected") {
    let status = initial;
    let refuseWhileSignedIn = false;
    let accountDelayMs = 0;
    const watchers = new Set<(status: HostStatus) => void>();
    let subscriptions = 0;
    let accountRequests = 0;
    let accountFill = 0xa2;
    let nameRequests = 0;
    let nameDelayMs = 0;
    let nameError: string | null = null;
    let nextNameFill: number | null = null;

    const provider = {
        getUserId: () => {
            nameRequests++;
            const fill = nextNameFill ?? accountFill;
            nextNameFill = null;
            const delay = nameDelayMs;
            const error = nameError;
            return {
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
                    if (error) {
                        return onErr({
                            tag: "Domain",
                            value: { tag: "V1", value: { tag: error } },
                        });
                    }
                    return onOk({ primaryUsername: `user-${fill.toString(16)}` });
                },
            };
        },
        getProductAccount: () => {
            accountRequests++;
            const signedIn = status === "Connected" && !refuseWhileSignedIn;
            const delay = accountDelayMs;
            const fill = accountFill;
            return {
                match: async (onOk: (v: unknown) => unknown, onErr: (e: unknown) => unknown) => {
                    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
                    return signedIn
                        ? onOk({ publicKey: new Uint8Array(32).fill(fill) })
                        : onErr({
                              tag: "Domain",
                              value: { tag: "V1", value: { tag: "NotConnected" } },
                          });
                },
            };
        },
        subscribeAccountConnectionStatus: (callback: (status: string) => void) => {
            subscriptions++;
            watchers.add(callback);
            setTimeout(() => {
                if (watchers.has(callback)) callback(status);
            }, 0);
            return () => {
                watchers.delete(callback);
            };
        },
    };

    const set = (next: HostStatus) => {
        status = next;
        for (const watcher of watchers) watcher(next);
    };

    return {
        load: () => Promise.resolve(provider as unknown as AccountsProvider),
        signOut: () => set("Disconnected"),
        signIn: () => set("Connected"),
        /**
         * Replace the session with another user's, with no sign-out between: the
         * host sends `Connected` again, and the product account is the new user's.
         */
        switchUser: (fill: number) => {
            accountFill = fill;
            set("Connected");
        },
        /** Sign in or out without telling anyone, as before a subscription exists. */
        setSilently: (next: HostStatus) => {
            status = next;
        },
        /** Keep refusing the product account as signed out, even when signed in. */
        refuseAccount: () => {
            refuseWhileSignedIn = true;
        },
        /** Answer the product account again. */
        allowAccount: () => {
            refuseWhileSignedIn = false;
        },
        /** Answer each name request after this long, as a prompt the user leaves open. */
        delayName: (ms: number) => {
            nameDelayMs = ms;
        },
        /** Answer the next name request with this user, who left before the account request. */
        nameNextRequestFor: (fill: number) => {
            nextNameFill = fill;
        },
        /** Refuse each name request, as a user who declines the prompt. */
        declineName: () => {
            nameError = "PermissionDenied";
        },
        /** Fail each name request, as a host that hasn't found the name yet. */
        failName: () => {
            nameError = "Unknown";
        },
        /** Answer each name request again. */
        allowName: () => {
            nameError = null;
        },
        /** Answer each product account request after this long. */
        delayAccount: (ms: number) => {
            accountDelayMs = ms;
        },
        get subscriptions() {
            return subscriptions;
        },
        get accountRequests() {
            return accountRequests;
        },
        get nameRequests() {
            return nameRequests;
        },
    };
}

function hostProvider(
    session: ReturnType<typeof hostSession>,
    options: { requestName?: boolean } = {},
) {
    return new HostProvider({
        maxRetries: 1,
        loadAccountsProvider: session.load,
        requestChainSubmitPermission: false,
        productAccount: { dotNsIdentifier: "myapp.dot", requestName: options.requestName ?? false },
    });
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("HostProvider sign-in status", () => {
    async function connected(session: ReturnType<typeof hostSession>) {
        const provider = hostProvider(session);
        const statuses: ConnectionStatus[] = [];
        const accounts: SignerAccount[][] = [];
        provider.onStatusChange((s) => statuses.push(s));
        provider.onAccountsChange((a) => accounts.push(a));
        const result = await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        return { provider, result, statuses, accounts };
    }

    test("the status the host sends first is not a change", async () => {
        const signedIn = await connected(hostSession("Connected"));
        expect(signedIn.result.ok && signedIn.result.value.length).toBe(1);
        expect(signedIn.statuses).toEqual([]);
        expect(signedIn.accounts).toEqual([]);

        const signedOut = await connected(hostSession("Disconnected"));
        expect(signedOut.result.ok && signedOut.result.value.length).toBe(0);
        expect(signedOut.statuses).toEqual([]);
        expect(signedOut.accounts).toEqual([]);
    });

    test("a sign-out is reported once and clears the accounts", async () => {
        const session = hostSession();
        const { statuses, accounts } = await connected(session);
        session.signOut();
        session.signOut();
        expect(statuses).toEqual(["disconnected"]);
        expect(accounts).toEqual([[]]);
    });

    test("a sign-in after a sign-out is reported once and fetches the accounts again", async () => {
        const session = hostSession();
        const { statuses, accounts } = await connected(session);
        session.signOut();
        session.signIn();
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(statuses).toEqual(["disconnected", "connected"]);
        expect(accounts.map((a) => a.length)).toEqual([0, 1]);
        // The second Connected could be a new session, so it fetches again.
        expect(session.accountRequests).toBe(4);
        expect(session.subscriptions).toBe(1);
    });

    test("a sign-in before the first status, after connect() found the user signed out, fetches the accounts", async () => {
        const session = hostSession("Disconnected");
        const provider = hostProvider(session);
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        const result = await provider.connect();
        expect(result.ok && result.value).toEqual([]);
        // Signed in while, say, the ChainSubmit prompt was open: the first status says Connected.
        session.setSilently("Connected");
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts.map((a) => a.length)).toEqual([1]);
    });

    test("a sign-in whose account stays refused fetches with the retries and stops", async () => {
        const session = hostSession();
        const provider = new HostProvider({
            maxRetries: 3,
            retryDelay: 10,
            loadAccountsProvider: session.load,
            requestChainSubmitPermission: false,
            productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
        });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        session.refuseAccount();
        session.signIn();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(accounts).toEqual([[]]);
        expect(session.accountRequests).toBe(2 + 3);
        expect(session.subscriptions).toBe(1);
    });

    test("a sign-out while the sign-in fetch is in flight drops what it fetches", async () => {
        const session = hostSession();
        const { accounts } = await connected(session);
        session.signOut();
        session.delayAccount(20);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5);
        session.signOut();
        await vi.advanceTimersByTimeAsync(60_000);
        // The fetch answered with the account, but after the sign-out.
        expect(session.accountRequests).toBe(3);
        expect(accounts).toEqual([[], []]);
    });
    test("a session replaced by another user's fetches the new user's account", async () => {
        const session = hostSession();
        const { accounts } = await connected(session);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts).toHaveLength(1);
        expect(accounts[0]?.[0]?.publicKey).toEqual(new Uint8Array(32).fill(0xc3));
    });

    test("a session replaced by a user with no product account clears the accounts", async () => {
        const session = hostSession();
        const { statuses, accounts } = await connected(session);
        session.refuseAccount();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(statuses).toEqual([]);
        expect(accounts).toEqual([[]]);
    });

    test("a session replaced while connect() asks for ChainSubmit is reported", async () => {
        const session = hostSession();
        let grant = (_granted: boolean) => {};
        const provider = new HostProvider({
            maxRetries: 1,
            loadAccountsProvider: session.load,
            requestChainSubmitPermissionFn: () =>
                new Promise<boolean>((resolve) => {
                    grant = resolve;
                }),
            productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
        });
        const connecting = provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        grant(true);
        const result = await connecting;
        expect(result.ok && result.value[0]?.publicKey).toEqual(new Uint8Array(32).fill(0xc3));
    });

    test("a sign-out while connect() asks for ChainSubmit resolves with no accounts", async () => {
        const session = hostSession();
        let grant = (_granted: boolean) => {};
        const provider = new HostProvider({
            maxRetries: 1,
            loadAccountsProvider: session.load,
            requestChainSubmitPermissionFn: () =>
                new Promise<boolean>((resolve) => {
                    grant = resolve;
                }),
            productAccount: { dotNsIdentifier: "myapp.dot", requestName: false },
        });
        const connecting = provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        grant(true);
        const result = await connecting;
        expect(result.ok && result.value).toEqual([]);
    });

    test("a new session asks for the name only when the account changed", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        const result = await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        expect(result.ok && result.value[0]?.name).toBe("user-a2");
        expect(session.nameRequests).toBe(1);

        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(1);
        expect(accounts).toEqual([]);

        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(2);
        expect(accounts.map((a) => a[0]?.name)).toEqual([null, "user-c3"]);
    });

    test("a new session reports the account before a slow name", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(10_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts.map((a) => a[0]?.publicKey[0])).toEqual([0xc3]);
        // A sign-out before the name arrives drops it.
        session.signOut();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(accounts.map((a) => a.length)).toEqual([1, 0]);
    });

    test("a Connected while a new session's name is fetched still reports the name", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(accounts.map((a) => a[0]?.name)).toEqual([null, "user-c3"]);
    });

    test("a name owed to a session that went away asks for no name later", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        // The next session has no product account, while the name is still owed.
        session.refuseAccount();
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        session.allowAccount();
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(accounts.map((a) => (a.length === 0 ? "none" : a[0]?.name))).toEqual([
            null,
            "none",
            null,
            "user-c3",
        ]);
        const names = session.nameRequests;
        // A plain info update asks for nothing more.
        session.failName();
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(names);
        expect(accounts).toHaveLength(4);
    });

    test("a signed-in user with no account is asked for the name only once an account returns", async () => {
        const session = hostSession();
        session.refuseAccount();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        const requests = session.nameRequests;

        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(requests);
        expect(names).toEqual([]);

        session.allowAccount();
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(requests + 1);
        expect(names).toEqual([null, "user-a2"]);
    });

    test("a session replaced while connect() waits on the name switches on the first status", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        session.delayName(1_000);
        const connecting = provider.connect();
        await vi.advanceTimersByTimeAsync(10);
        // Nothing is subscribed yet, so no one hears of the switch.
        expect(session.subscriptions).toBe(0);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(5_000);
        const result = await connecting;
        expect(result.ok && result.value[0]?.publicKey[0]).toBe(0xa2);
        expect(accounts.map((a) => [a[0]?.publicKey[0], a[0]?.name])).toEqual([
            [0xc3, null],
            [0xc3, "user-c3"],
        ]);
    });

    test("a name the host finds only after the request failed arrives on the next Connected", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.failName();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(names).toEqual([null]);

        session.allowName();
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(names).toEqual([null, "user-c3"]);

        const requests = session.nameRequests;
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(requests);
    });

    test("a Connected while the name request is open does not ask a second time", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        const requests = session.nameRequests;
        session.signIn();
        await vi.advanceTimersByTimeAsync(10);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(requests);
        expect(names).toEqual([null, "user-c3"]);
    });

    test("a Connected while a sign-in's name request is open does not ask a second time", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        session.delayName(1_000);
        session.signIn();
        await vi.advanceTimersByTimeAsync(10);
        const requests = session.nameRequests;
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(requests);
        expect(names).toEqual([null, "user-a2"]);
    });

    test("a new user's name is asked for while the last user's request is open", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(10);
        session.switchUser(0xd4);
        // The last user's answer arrives first, and must not end the new request.
        await vi.advanceTimersByTimeAsync(995);
        const requests = session.nameRequests;
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(requests);
        expect(accounts.map((a) => [a[0]?.publicKey[0], a[0]?.name])).toEqual([
            [0xc3, null],
            [0xd4, null],
            [0xd4, "user-d4"],
        ]);
    });

    test("declining the open request counts for the Connected that joined it", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.declineName();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        const requests = session.nameRequests;
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(requests);
    });

    test("a Connected that joined a request that fails asks once more", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.failName();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        const requests = session.nameRequests;
        // The host has the name by now, but the open request was sent before.
        session.allowName();
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(session.nameRequests).toBe(requests + 1);
        expect(names).toEqual([null, "user-c3"]);
    });

    test("connecting again after a disconnect does not wait on the old name request", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        session.delayName(60_000);
        void provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        provider.disconnect();
        session.delayName(0);
        const connecting = provider.connect();
        await vi.advanceTimersByTimeAsync(10);
        const result = await Promise.race([connecting, Promise.resolve(null)]);
        expect(result?.ok && result.value[0]?.name).toBe("user-a2");
    });

    test("a name request whose account is still on its way is not joined", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        provider.onAccountsChange((a) => accounts.push(a));
        session.delayAccount(20);
        session.delayName(1_000);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5);
        // The request above is for the user before this one.
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(accounts.map((a) => [a[0]?.publicKey[0], a[0]?.name])).toEqual([
            [0xc3, null],
            [0xc3, "user-c3"],
        ]);
    });

    test("a name request answered with another user's account on its way is dropped", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        provider.onAccountsChange((a) => accounts.push(a));
        session.delayAccount(20);
        session.delayName(1_000);
        // The host answers the name for one user and the account for the next.
        session.nameNextRequestFor(0xc3);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5);
        session.signIn();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(accounts.map((a) => [a[0]?.publicKey[0], a[0]?.name])).toEqual([
            [0xa2, null],
            [0xa2, "user-a2"],
        ]);
    });

    test("a user who declines to share their name is not asked again, but the next user is", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const names: (string | null | undefined)[] = [];
        provider.onAccountsChange((a) => names.push(a[0]?.name));
        session.declineName();
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(1);

        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(2);

        session.allowName();
        session.switchUser(0xd4);
        await vi.advanceTimersByTimeAsync(0);
        expect(session.nameRequests).toBe(3);
        expect(names).toEqual([null, null, "user-d4"]);
    });

    test("a new session whose name fetch fails reports the account once", async () => {
        const session = hostSession();
        const provider = hostProvider(session, { requestName: true });
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        await vi.advanceTimersByTimeAsync(0);
        session.failName();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts.map((a) => a[0]?.name)).toEqual([null]);
    });

    test("a new session without the name never asks for the name", async () => {
        const session = hostSession();
        const { accounts } = await connected(session);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts).toHaveLength(1);
        expect(session.accountRequests).toBe(3);
        expect(session.nameRequests).toBe(0);
    });

    test("a second Connected while the fetch is in flight reports only the last session", async () => {
        const session = hostSession();
        const { accounts } = await connected(session);
        session.delayAccount(20);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(5);
        session.switchUser(0xd4);
        await vi.advanceTimersByTimeAsync(100);
        expect(accounts.map((a) => a[0]?.publicKey[0])).toEqual([0xd4]);
    });

    test("a Connected for the same user's session fetches again and reports nothing", async () => {
        const session = hostSession();
        const { statuses, accounts } = await connected(session);
        session.signIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(session.accountRequests).toBe(3);
        expect(statuses).toEqual([]);
        expect(accounts).toEqual([]);
    });

    test("a sign-out between the account fetch and the first status still clears the accounts", async () => {
        const session = hostSession();
        const provider = hostProvider(session);
        const accounts: SignerAccount[][] = [];
        provider.onAccountsChange((a) => accounts.push(a));
        await provider.connect();
        session.signOut();
        await vi.advanceTimersByTimeAsync(0);
        expect(accounts).toEqual([[]]);
    });
});

describe("SignerManager over a host the user signs out of", () => {
    function manager(session: ReturnType<typeof hostSession>) {
        return new SignerManager({
            createProvider: () => hostProvider(session),
            persistence: null,
        });
    }

    test("a sign-out clears the account and connects no more", async () => {
        const session = hostSession();
        const signer = manager(session);
        const states: string[] = [];
        signer.subscribe((s) => states.push(`${s.status}:${s.accounts.length}`));
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);

        session.signOut();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(signer.getState()).toMatchObject({
            status: "connected",
            accounts: [],
            selectedAccount: null,
            error: null,
        });
        expect(states).toEqual(["connecting:0", "connected:1", "connected:0"]);
        expect(session.accountRequests).toBe(2);
        expect(session.subscriptions).toBe(1);
        signer.destroy();
    });

    test("a sign-in after a sign-out fetches the account again and fires onConnect", async () => {
        const session = hostSession();
        const onConnect = vi.fn();
        const signer = new SignerManager({
            createProvider: () => hostProvider(session),
            persistence: null,
            onConnect,
        });
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        await vi.advanceTimersByTimeAsync(0);

        session.signIn();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(signer.getState().status).toBe("connected");
        expect(signer.getState().accounts).toHaveLength(1);
        expect(signer.getState().selectedAccount).not.toBeNull();
        expect(session.accountRequests).toBe(3);
        expect(session.subscriptions).toBe(1);
        expect(onConnect).toHaveBeenCalledTimes(2);
        signer.destroy();
    });

    test("a session replaced by another user's selects the new user's account and fires onConnect", async () => {
        const session = hostSession();
        const signals: AbortSignal[] = [];
        const onConnect = vi.fn((_account: SignerAccount, ctx: { signal: AbortSignal }) => {
            signals.push(ctx.signal);
            return new Promise<void>(() => {});
        });
        const signer = new SignerManager({
            createProvider: () => hostProvider(session),
            persistence: null,
            onConnect,
        });
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(signer.getState().accounts.map((a) => a.publicKey)).toEqual([
            new Uint8Array(32).fill(0xc3),
        ]);
        expect(signer.getState().selectedAccount?.publicKey).toEqual(new Uint8Array(32).fill(0xc3));
        expect(onConnect).toHaveBeenCalledTimes(2);
        expect(signals[0]?.aborted).toBe(true);
        signer.destroy();
    });

    test("opening signed out connects once, and a sign-in then fetches the account", async () => {
        const session = hostSession("Disconnected");
        const signer = manager(session);
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(signer.getState()).toMatchObject({ status: "connected", accounts: [] });
        expect(session.accountRequests).toBe(1);

        session.signIn();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(signer.getState().accounts).toHaveLength(1);
        expect(session.accountRequests).toBe(2);
        signer.destroy();
    });

    test("a session replaced by another user's fires onConnect once, then fills in the name", async () => {
        const session = hostSession();
        const names: (string | null)[] = [];
        const signer = new SignerManager({
            createProvider: () => hostProvider(session, { requestName: true }),
            persistence: null,
            onConnect: (account) => {
                names.push(account.name);
            },
        });
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        session.delayName(1_000);
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(names).toEqual(["user-a2", null]);
        expect(signer.getState().selectedAccount?.name).toBe("user-c3");
        expect(signer.getState().selectedAccount?.publicKey).toEqual(new Uint8Array(32).fill(0xc3));
        signer.destroy();
    });

    test("a session replaced by a user with no product account clears the selection", async () => {
        const session = hostSession();
        const signer = manager(session);
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        session.refuseAccount();
        session.switchUser(0xc3);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(signer.getState()).toMatchObject({ accounts: [], selectedAccount: null });
        signer.destroy();
    });

    test("a sign-out aborts a running onConnect", async () => {
        const session = hostSession();
        const signals: AbortSignal[] = [];
        const signer = new SignerManager({
            createProvider: () => hostProvider(session),
            persistence: null,
            onConnect: (_account, ctx) => {
                signals.push(ctx.signal);
                return new Promise<void>(() => {});
            },
        });
        await signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        expect(signals[0]?.aborted).toBe(false);
        session.signOut();
        expect(signals[0]?.aborted).toBe(true);
        signer.destroy();
    });

    test("a sign-out while connect() loads the saved account is not undone", async () => {
        const session = hostSession();
        const signer = new SignerManager({
            createProvider: () => hostProvider(session),
            persistence: {
                getItem: () => new Promise((resolve) => setTimeout(() => resolve(null), 50)),
                setItem: () => {},
                removeItem: () => {},
            },
        });
        const connecting = signer.connect("host");
        await vi.advanceTimersByTimeAsync(0);
        session.signOut();
        await vi.advanceTimersByTimeAsync(100);
        await connecting;
        expect(signer.getState()).toMatchObject({
            status: "connected",
            accounts: [],
            selectedAccount: null,
        });
        signer.destroy();
    });
});

describe("SignerManager over a provider other than the host", () => {
    test("a disconnected status still connects again, and connected does nothing", async () => {
        const { createFakeSignerProvider } = await import("./testing.js");
        const provider = createFakeSignerProvider({ accounts: [] });
        const signer = new SignerManager({ createProvider: () => provider, persistence: null });
        await signer.connect("dev");
        provider.emitStatus("connected");
        expect(provider.calls.map((c) => c.method)).toEqual(["connect"]);
        provider.emitStatus("disconnected");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(provider.calls.map((c) => c.method)).toContain("disconnect");
        expect(provider.calls.filter((c) => c.method === "connect")).toHaveLength(2);
        signer.destroy();
    });
});
