// Copyright 2026 Parity Technologies (UK) Ltd.
// SPDX-License-Identifier: Apache-2.0
/**
 * Route picking: the caller lists the routes it could run, best first, a rail is asked about each
 * in that order, and the first it accepts wins. Feasibility, not price: an earlier route is never
 * passed over for a cheaper later one.
 */
import { type Result, err, normalizeError, ok } from "@parity/result";
import { CashConversionError } from "./errors.js";
import type { ConversionRoute } from "./route.js";

/**
 * A rail's answer about one route that it cannot run: the amount is under its minimum, in CASH
 * base units; it has no quote for that pair; or it is not answering at all.
 */
export type RouteDecline =
    | { kind: "too-small"; minimumCash: bigint }
    | { kind: "refused"; reason: string }
    | { kind: "outage"; reason: string };

/** A rail's answer about one route: accepted with its figure, or declined. */
export type RouteAnswer<T> = { kind: "accepted"; value: T } | RouteDecline;

/** The route picked with the rail's figure for it, or why none was. */
export type RoutePick<T> = { kind: "picked"; route: ConversionRoute; value: T } | RouteDecline;

/**
 * Asks `ask` about each route in order, one at a time, and returns the first accepted. An outage
 * stops the walk, since the next route goes to the same rail, and is what is returned: a later
 * route might have accepted. Otherwise, with none accepted, the smallest minimum when any answer
 * was too small, else the first refusal. An `ask` that throws fails the pick.
 */
export async function pickRoute<T>(
    routes: readonly ConversionRoute[],
    ask: (route: ConversionRoute) => Promise<RouteAnswer<T>>,
): Promise<Result<RoutePick<T>, CashConversionError>> {
    let smallest: Extract<RouteDecline, { kind: "too-small" }> | undefined;
    let outage: Extract<RouteDecline, { kind: "outage" }> | undefined;
    let refusal: Extract<RouteDecline, { kind: "refused" }> | undefined;
    try {
        for (const route of routes) {
            const answer = await ask(route);
            if (answer.kind === "accepted")
                return ok({ kind: "picked", route, value: answer.value });
            if (answer.kind === "too-small") {
                if (smallest === undefined || answer.minimumCash < smallest.minimumCash) {
                    smallest = answer;
                }
            } else if (answer.kind === "refused") {
                refusal ??= answer;
            } else {
                outage = answer;
                break;
            }
        }
    } catch (cause) {
        return err(normalizeError(cause, CashConversionError));
    }
    const decline = outage ?? smallest ?? refusal;
    if (decline === undefined)
        return err(new CashConversionError("pickRoute needs at least one route"));
    return ok(decline);
}
