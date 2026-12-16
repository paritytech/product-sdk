// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * `Score.Participants`, read in both shapes the People runtimes store: `Recognized(id)`,
 * and `Recognized { id, newly_recognized }` from individuality-community#270 on. PAPI's
 * typed API rejects either descriptor against the other runtime, so the reads use the
 * unsafe API. `toPersonhoodParticipant` in `decode.ts` decodes both shapes.
 */
import type { BlockSource } from "./chain.js";
import type { RawParticipant } from "./decode.js";
import type { PinnedChain, ReadAt } from "./pinned.js";
import type { PlayerKey } from "./player-key.js";
import type { UnsafeApiClient } from "./players.js";
import type { WatchAt, WatchedValue } from "./watch.js";

/** `Score.Participants` on the unsafe API. Absent for a key the game has never scored. */
export interface ParticipantsEntry {
    getValue: (key: PlayerKey, options: ReadAt) => Promise<RawParticipant | undefined>;
    watchValue: (key: PlayerKey, options: WatchAt) => WatchedValue<RawParticipant | undefined>;
}

/**
 * The `Score.Participants` point read, which works whichever descriptors built the
 * typed API. The typed entry is not read: it is what rejects a chain without the
 * `Score` pallet.
 */
export interface ScoreParticipantsChain extends PinnedChain {
    individuality: { query: { Score: { Participants: unknown } } };
    raw: { individuality: BlockSource & UnsafeApiClient };
}

export function participantsEntry(client: UnsafeApiClient): ParticipantsEntry {
    const api = client.getUnsafeApi() as { query: { Score: { Participants: ParticipantsEntry } } };
    return api.query.Score.Participants;
}
