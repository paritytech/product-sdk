// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `Game.Players`, read in both shapes the People runtimes store: `registered: bool`,
 * and the `registration` enum from individuality-community#254 on. PAPI's typed API
 * rejects either descriptor against the other runtime, so the reads use the unsafe API.
 */
import type { BlockSource } from "./chain.js";
import { IndividualityDecodeError } from "./errors.js";
import type { PinnedChain, ReadAt } from "./pinned.js";
import type { PlayerKey } from "./player-key.js";
import type { WatchAt, WatchedValue } from "./watch.js";

/**
 * Where a player record stands in the current game. `Unregistered` signed up,
 * then left with `Game.unregister`: not playing, and unable to sign up again
 * until the game ends (`Game.UnregisteredFromGame`).
 */
export type PlayerRegistrationState = "NotRegistered" | "Registered" | "Unregistered";

/** A `Game.Players` value as either runtime decodes it, narrowed to the registration. */
export type RawPlayer = { registered: boolean } | { registration: { type: string } };

/**
 * The `PolkadotClient` that `fromPapi` and `@parity/product-sdk-chain-client` put
 * under `raw.individuality`. PAPI types its unsafe API without the chain's
 * pallets, so {@link playersEntry} narrows it.
 */
export interface UnsafeApiClient {
    getUnsafeApi(): unknown;
}

/** The `Game.Players` point read, which works whichever descriptors built the typed API. */
export interface GamePlayersChain extends PinnedChain {
    raw: { individuality: BlockSource & UnsafeApiClient };
}

/** `Game.Players` on the unsafe API. Absent for a player who never signed up, or was archived. */
export interface PlayersEntry {
    getValue: (key: PlayerKey, options: ReadAt) => Promise<RawPlayer | undefined>;
    watchValue: (key: PlayerKey, options: WatchAt) => WatchedValue<RawPlayer | undefined>;
}

export function playersEntry(client: UnsafeApiClient): PlayersEntry {
    const api = client.getUnsafeApi() as { query: { Game: { Players: PlayersEntry } } };
    return api.query.Game.Players;
}

/** @throws IndividualityDecodeError on a registration variant this package does not know. */
export function toPlayerRegistrationState(raw: RawPlayer): PlayerRegistrationState {
    if ("registered" in raw) return raw.registered ? "Registered" : "NotRegistered";
    switch (raw.registration.type) {
        case "NotRegistered":
        case "Registered":
        case "Unregistered":
            return raw.registration.type;
        default:
            throw new IndividualityDecodeError("unknown player registration variant");
    }
}

/** The registration of `key` at `at`, or `undefined` when it has no player record. */
export async function readPlayerRegistration(
    chain: GamePlayersChain,
    key: PlayerKey,
    at: ReadAt,
): Promise<PlayerRegistrationState | undefined> {
    const raw = await playersEntry(chain.raw.individuality).getValue(key, at);
    return raw === undefined ? undefined : toPlayerRegistrationState(raw);
}

if (import.meta.vitest) {
    const { expect, test } = import.meta.vitest;

    test.each([
        [{ registered: false }, "NotRegistered"],
        [{ registered: true }, "Registered"],
        [{ registration: { type: "NotRegistered" } }, "NotRegistered"],
        [{ registration: { type: "Registered" } }, "Registered"],
        [{ registration: { type: "Unregistered" } }, "Unregistered"],
    ])("%j reads as %s", (raw, state) => {
        expect(toPlayerRegistrationState(raw)).toBe(state);
    });

    test("a registration variant from a later runtime fails to decode", () => {
        // Read as not registered, it would report `canSignUp` for a sign-up the chain rejects.
        expect(() => toPlayerRegistrationState({ registration: { type: "Banned" } })).toThrow(
            IndividualityDecodeError,
        );
    });
}
