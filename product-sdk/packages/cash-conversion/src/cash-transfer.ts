// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Which transfer moves CASH between Asset Hub and People on the connected network, read from the
 * XCM trust each runtime enforces through TrustedQueryApi. Both chains are asked through papi's
 * unsafe API: People's generated descriptors list the API on some networks and not others, and
 * the unsafe API reads the live metadata instead.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import type { Location } from "./asset.js";
import { CashConversionError, NoCashTransferError } from "./errors.js";
import type { ConversionNetwork } from "./stack.js";
import { siblingOrigin } from "./xcm-dry-run.js";

/** How CASH crosses between Asset Hub and People: teleported, or reserve-transferred from Asset Hub. */
export type CashTransfer = "teleport" | "reserve";

// Substrate lists a runtime API in `System.Version.apis` by the 8-byte blake2b hash of its name.
const TRUSTED_QUERY_API_ID = "0x2609be83ac4468dc";

type TrustQuery = (asset: unknown, location: unknown) => Promise<unknown>;

// The unsafe API is a proxy: every entry exists as a function and the call fails when the runtime
// lacks it, so presence is read from System.Version rather than from the entry.
type ChainApi = {
    constants: { System: { Version: () => Promise<unknown> } };
    apis: {
        TrustedQueryApi: { is_trusted_teleporter: TrustQuery; is_trusted_reserve: TrustQuery };
    };
};

/** The part of papi's `PolkadotClient` this read uses, so a client fits as it is. */
export interface UnsafeApiSource {
    getUnsafeApi(): unknown;
}

const chainApi = (client: UnsafeApiSource) => client.getUnsafeApi() as ChainApi;

/**
 * Asset Hub must answer. Teleport when Asset Hub trusts it and People agrees or cannot answer;
 * reserve otherwise when People trusts Asset Hub as CASH's reserve or cannot answer. When People
 * cannot answer, nothing on People backs the result: a dry run of the transfer there is what
 * confirms it.
 */
export async function chooseCashTransfer(
    chain: { raw: { assetHub: UnsafeApiSource; individuality: UnsafeApiSource } },
    network: ConversionNetwork,
): Promise<Result<CashTransfer, CashConversionError>> {
    try {
        return ok(await choose(chain.raw, network));
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
}

async function choose(
    raw: { assetHub: UnsafeApiSource; individuality: UnsafeApiSource },
    network: ConversionNetwork,
): Promise<CashTransfer> {
    const assetHub = chainApi(raw.assetHub);
    const people = chainApi(raw.individuality);
    if (!(await listsTrustedQueryApi(assetHub))) {
        throw new CashConversionError("Asset Hub's runtime does not implement TrustedQueryApi");
    }
    const peopleAnswers = await listsTrustedQueryApi(people);

    const cashOnAssetHub = someCash(network.cash.location);
    const cashOnPeople = someCash(network.cash.locationOnPeople);
    const peopleLocation = siblingOrigin(network.people.paraId);
    const assetHubLocation = siblingOrigin(network.assetHub.paraId);

    const peopleTrusts = async (ask: () => Promise<unknown>) =>
        !peopleAnswers || answerOf(await ask());
    const trustedQuery = people.apis.TrustedQueryApi;

    const assetHubTeleports = answerOf(
        await assetHub.apis.TrustedQueryApi.is_trusted_teleporter(cashOnAssetHub, peopleLocation),
    );
    if (
        assetHubTeleports &&
        (await peopleTrusts(() =>
            trustedQuery.is_trusted_teleporter(cashOnPeople, assetHubLocation),
        ))
    ) {
        return "teleport";
    }
    if (await peopleTrusts(() => trustedQuery.is_trusted_reserve(cashOnPeople, assetHubLocation))) {
        return "reserve";
    }
    throw new NoCashTransferError();
}

async function listsTrustedQueryApi(api: ChainApi): Promise<boolean> {
    const version: unknown = await api.constants.System.Version();
    const apis = (version as { apis?: unknown }).apis;
    if (!Array.isArray(apis)) throw new CashConversionError("System.Version lists no runtime apis");
    return apis.some((entry: unknown) => Array.isArray(entry) && entry[0] === TRUSTED_QUERY_API_ID);
}

// Trust does not depend on the amount, so any positive fungible amount asks the same question.
const someCash = (location: Location) => ({
    type: "V5",
    value: { id: location, fun: { type: "Fungible", value: 1n } },
});

function answerOf(result: unknown): boolean {
    const answer = result as { success?: unknown; value?: unknown };
    if (answer.success === true && typeof answer.value === "boolean") return answer.value;
    const kind = (answer.value as { type?: unknown } | undefined)?.type;
    throw new CashConversionError(
        `TrustedQueryApi failed: ${typeof kind === "string" ? kind : "unknown error"}`,
    );
}
