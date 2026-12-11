// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Answering quote asks: refusals, checking an ask against what the provider
 * serves, and a quote id that carries the terms a quote priced.
 *
 * @module
 */
import type {
    FundingDirection,
    FundingQuote,
    FundingQuoteAnswer,
    FundingQuoteAsk,
    FundingRail,
} from "@parity/truapi";

import { type Result, err, ok } from "../result.js";

/** Refusals to answer an ask with. */
export const refuse = {
    /** Not offered in the user's country. */
    countryUnsupported(): FundingQuoteAnswer {
        return { tag: "Refused", value: { reason: { tag: "CountryUnsupported" } } };
    },
    /** Below the provider's minimum, in balance units. */
    belowMinimum(min: bigint): FundingQuoteAnswer {
        return { tag: "Refused", value: { reason: { tag: "BelowMinimum", value: { min } } } };
    },
    /** Above the provider's maximum, in balance units. */
    aboveMaximum(max: bigint): FundingQuoteAnswer {
        return { tag: "Refused", value: { reason: { tag: "AboveMaximum", value: { max } } } };
    },
    /** The provider cannot price it now. */
    unavailable(): FundingQuoteAnswer {
        return { tag: "Refused", value: { reason: { tag: "Unavailable" } } };
    },
    /** Any other reason, shown to the user. */
    other(message: string): FundingQuoteAnswer {
        return { tag: "Refused", value: { reason: { tag: "Other", value: { message } } } };
    },
};

/** Answer an ask with the provider's price. */
export function quoted(quote: FundingQuote): FundingQuoteAnswer {
    return { tag: "Quoted", value: { quote } };
}

/** What a provider serves, for {@link validateAsk}. Every field left out allows all. */
export interface AskPolicy {
    /** Directions served. */
    directions?: readonly FundingDirection[];
    /** Per rail, the ISO 3166-1 alpha-2 countries served (any case). */
    countries?: Partial<Record<FundingRail, readonly string[]>>;
    /** Crypto networks served, such as `["polkadot"]`. */
    networks?: readonly string[];
    /** Per rail, the asset symbols taken (In) or paid out (Out), any case. */
    assets?: Partial<Record<FundingRail, readonly string[]>>;
    /** Smallest amount, in balance units. */
    min?: bigint;
    /** Largest amount, in balance units. */
    max?: bigint;
}

const lower = (values: readonly string[]) => values.map((value) => value.toLowerCase());

/**
 * `ok(ask)` when the provider serves it, otherwise `err` with the refusal to
 * answer. Checks direction, country, network, asset, then the limits.
 *
 * @example
 * ```ts
 * onQuote(ask) {
 *     const served = validateAsk(ask, POLICY);
 *     return served.ok ? quoted(price(served.value)) : served.error;
 * }
 * ```
 */
export function validateAsk(
    ask: FundingQuoteAsk,
    policy: AskPolicy,
): Result<FundingQuoteAsk, FundingQuoteAnswer> {
    if (policy.directions && !policy.directions.includes(ask.direction)) {
        return err(refuse.unavailable());
    }
    const countries = policy.countries?.[ask.rail];
    if (countries && !(ask.country && lower(countries).includes(ask.country.toLowerCase()))) {
        return err(refuse.countryUnsupported());
    }
    if (ask.rail === "Crypto" && policy.networks) {
        if (!(ask.network && lower(policy.networks).includes(ask.network.toLowerCase()))) {
            return err(refuse.unavailable());
        }
    }
    const assets = policy.assets?.[ask.rail];
    if (assets && !lower(assets).includes(ask.asset.toLowerCase())) {
        return err(refuse.unavailable());
    }
    if (policy.min !== undefined && ask.amount < policy.min)
        return err(refuse.belowMinimum(policy.min));
    if (policy.max !== undefined && ask.amount > policy.max)
        return err(refuse.aboveMaximum(policy.max));
    return ok(ask);
}

/** The longest quote id the core shows. */
export const QUOTE_ID_MAX_LENGTH = 128;

/**
 * Why the core would not show `quote` for `ask`, or `undefined` when it
 * would. The core drops a quote whose id is empty, longer than
 * {@link QUOTE_ID_MAX_LENGTH} or holds control characters, that does not
 * price the ask's amount (`receiveAmount` for In, `sendAmount` for Out),
 * moves nothing either way, charges more in fees than the user sends, or
 * has expired by `now` (Unix ms).
 */
export function quoteProblem(
    ask: FundingQuoteAsk,
    quote: FundingQuote,
    now = Date.now(),
): string | undefined {
    const id = quote.quoteId;
    if (id.length === 0) return "the quote id is empty";
    if (id.length > QUOTE_ID_MAX_LENGTH) {
        return `the quote id is ${id.length} characters, over ${QUOTE_ID_MAX_LENGTH}`;
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the core refuses these
    if (/[\u0000-\u001f\u007f-\u009f]/.test(id)) return "the quote id holds control characters";
    const priced = ask.direction === "In" ? quote.receiveAmount : quote.sendAmount;
    if (priced !== ask.amount) return `the quote prices ${priced}, the ask is for ${ask.amount}`;
    if (quote.sendAmount <= 0n || quote.receiveAmount <= 0n) return "the quote moves nothing";
    if (quote.providerFee + quote.networkFee > quote.sendAmount) {
        return "the quote charges more in fees than the user sends";
    }
    if (quote.expiresAt !== undefined && BigInt(now) >= quote.expiresAt) {
        return "the quote has expired";
    }
    return undefined;
}

/** The terms a quote priced, which the assignment does not hand back on its own. */
export interface QuoteTerms {
    direction: FundingDirection;
    rail: FundingRail;
    asset: string;
    network?: string;
    /** Balance units. */
    amount: bigint;
    /** Unix ms the price holds until. */
    expiresAt: number;
    /** The provider's own data, such as its quote or order reference. */
    extra?: string;
}

const QUOTE_ID_VERSION = "pq2";
const RAIL_CODES: Record<FundingRail, string> = { Card: "c", Bank: "b", Crypto: "x" };
const RAILS = Object.fromEntries(
    Object.entries(RAIL_CODES).map(([rail, code]) => [code, rail as FundingRail]),
);
const NONE = "-";

/** A text field of a quote id: percent-encoded, with `.` escaped too. */
const escapeField = (value: string) => encodeURIComponent(value).replaceAll(".", "%2E");

/**
 * A quote id that carries its terms. The assignment hands back only the
 * chosen `FundingQuote`, not the rail, asset or network it priced, so a
 * provider puts them in the id it quotes under and reads them back.
 *
 * The id is short, as the core shows ids of at most
 * {@link QUOTE_ID_MAX_LENGTH} characters: `encode` throws a `RangeError` for
 * terms that do not fit, which a long `extra` can cause.
 *
 * The id is not authenticated: a provider whose price lives on its own
 * servers should put its own quote or order reference in `extra` and look it
 * up rather than trust the rest.
 */
export const quoteId = {
    encode(terms: QuoteTerms): string {
        const id = [
            QUOTE_ID_VERSION,
            (terms.direction === "In" ? "i" : "o") + RAIL_CODES[terms.rail],
            escapeField(terms.asset),
            terms.network === undefined ? NONE : escapeField(terms.network),
            terms.amount.toString(36),
            terms.expiresAt.toString(36),
            terms.extra === undefined ? NONE : escapeField(terms.extra),
        ].join(".");
        if (id.length > QUOTE_ID_MAX_LENGTH) {
            throw new RangeError(
                `the quote id is ${id.length} characters, over ${QUOTE_ID_MAX_LENGTH}`,
            );
        }
        return id;
    },
    decode(id: string): Result<QuoteTerms, "foreign" | "malformed"> {
        const fields = id.split(".");
        if (fields[0] !== QUOTE_ID_VERSION) return err("foreign");
        if (fields.length !== 7) return err("malformed");
        const [, kind = "", asset = "", network = "", amount = "", expiresAt = "", extra = ""] =
            fields;
        const direction = kind[0] === "i" ? "In" : kind[0] === "o" ? "Out" : undefined;
        const rail = RAILS[kind.slice(1)];
        if (!direction || !rail || !/^[0-9a-z]+$/.test(amount) || !/^[0-9a-z]+$/.test(expiresAt)) {
            return err("malformed");
        }
        try {
            const terms: QuoteTerms = {
                direction,
                rail,
                asset: decodeURIComponent(asset),
                amount: [...amount].reduce(
                    (sum, digit) => sum * 36n + BigInt(Number.parseInt(digit, 36)),
                    0n,
                ),
                expiresAt: Number.parseInt(expiresAt, 36),
            };
            if (network !== NONE) terms.network = decodeURIComponent(network);
            if (extra !== NONE) terms.extra = decodeURIComponent(extra);
            return ok(terms);
        } catch {
            return err("malformed");
        }
    },
};

if (import.meta.vitest) {
    const { test, expect, describe } = import.meta.vitest;

    const ask = (over: Partial<FundingQuoteAsk> = {}): FundingQuoteAsk => ({
        direction: "In",
        rail: "Card",
        asset: "EUR",
        amount: 50n,
        country: "PT",
        ...over,
    });

    describe("validateAsk", () => {
        const policy: AskPolicy = {
            directions: ["In"],
            countries: { Card: ["pt", "ES"] },
            networks: ["polkadot"],
            assets: { Card: ["EUR"], Crypto: ["USDT"] },
            min: 10n,
            max: 1_000n,
        };

        test("serves an ask inside the policy", () => {
            expect(validateAsk(ask(), policy)).toEqual(ok(ask()));
        });

        test.each([
            ["direction", ask({ direction: "Out" }), refuse.unavailable()],
            ["country", ask({ country: "US" }), refuse.countryUnsupported()],
            ["missing country", ask({ country: undefined }), refuse.countryUnsupported()],
            [
                "network",
                ask({ rail: "Crypto", asset: "USDT", network: "ethereum" }),
                refuse.unavailable(),
            ],
            ["asset", ask({ asset: "GBP" }), refuse.unavailable()],
            ["minimum", ask({ amount: 9n }), refuse.belowMinimum(10n)],
            ["maximum", ask({ amount: 1_001n }), refuse.aboveMaximum(1_000n)],
        ])("refuses on %s", (_what, refused, answer) => {
            expect(validateAsk(refused, policy)).toEqual(err(answer));
        });

        test("an empty policy serves everything", () => {
            expect(validateAsk(ask({ amount: 1n }), {}).ok).toBe(true);
        });
    });

    describe("quoteId", () => {
        const terms: QuoteTerms = {
            direction: "In",
            rail: "Crypto",
            asset: "USDT",
            network: "polkadot",
            amount: 1_000_000n,
            expiresAt: 1_700_000_000_000,
            extra: "order-7",
        };

        test("round-trips the terms in an id the core shows", () => {
            const id = quoteId.encode(terms);
            expect(id.length).toBeLessThanOrEqual(QUOTE_ID_MAX_LENGTH);
            expect(quoteId.decode(id)).toEqual(ok(terms));
        });

        test("round-trips terms with dots and no network", () => {
            const fiat: QuoteTerms = {
                direction: "Out",
                rail: "Bank",
                asset: "E.U R",
                amount: 2n ** 100n,
                expiresAt: 0,
            };
            expect(quoteId.decode(quoteId.encode(fiat))).toEqual(ok(fiat));
        });

        test("refuses terms too long for the core", () => {
            expect(() => quoteId.encode({ ...terms, extra: "x".repeat(120) })).toThrow(RangeError);
        });

        test("tells another provider's id from a broken one", () => {
            expect(quoteId.decode("their-quote")).toEqual(err("foreign"));
            expect(quoteId.decode("pq2.zz")).toEqual(err("malformed"));
            expect(quoteId.decode("pq2.iq.USDT.-.1.1.-")).toEqual(err("malformed"));
        });
    });

    describe("quoteProblem", () => {
        const quote: FundingQuote = {
            quoteId: "q",
            sendAmount: 52n,
            receiveAmount: 50n,
            providerFee: 1n,
            networkFee: 1n,
            assetDecimals: 2,
        };

        test("a quote that prices the ask is shown", () => {
            expect(quoteProblem(ask(), quote)).toBeUndefined();
        });

        test.each<[string, Partial<FundingQuote>, Partial<FundingQuoteAsk>?]>([
            ["an empty id", { quoteId: "" }],
            ["a long id", { quoteId: "q".repeat(129) }],
            ["a control character", { quoteId: "q\n1" }],
            ["another amount", { receiveAmount: 49n }],
            ["the send side on a withdrawal", {}, { direction: "Out" }],
            ["fees over what is sent", { providerFee: 60n }],
            ["an expired quote", { expiresAt: 1n }],
        ])("drops %s", (_what, over, askOver) => {
            expect(quoteProblem(ask(askOver), { ...quote, ...over })).toBeDefined();
        });
    });
}
