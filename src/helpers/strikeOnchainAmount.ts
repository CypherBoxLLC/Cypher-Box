/**
 * The amount of a Strike on-chain send: what Strike is asked for, and the last check before it is paid.
 *
 * The review screen shows an amount in sats. Strike is asked for a quote in BTC, and the swipe
 * executes that quote. Both steps go by the sats on the screen and by nothing else. No exchange
 * rate takes part, so the phone's currency and the way it writes numbers cannot change the amount.
 */

export const SATS_PER_BTC = 100_000_000;

/**
 * The sats the review screen shows for a Strike send. `value` is what was typed and `converted`
 * is its conversion, so the sats are `value` when sats were typed and `converted` when fiat was.
 * Null when there is no positive amount to read.
 */
export function strikeSendSats(isSats: unknown, value: unknown, converted: unknown): number | null {
    const raw = isSats ? value : converted;
    if (raw === null || raw === undefined || raw === '') return null;
    const sats = Math.round(Number(raw));
    return Number.isFinite(sats) && sats > 0 ? sats : null;
}

/** A BTC figure from Strike (a decimal string or a number) as whole sats. Null when it is not a number. */
export function btcToSats(btc: unknown): number | null {
    if (btc === null || btc === undefined || btc === '') return null;
    const sats = Math.round(Number(btc) * SATS_PER_BTC);
    return Number.isFinite(sats) ? sats : null;
}

/** A fee tier's estimated fee in sats. A tier that lists no fee has none; a fee that is not a number cannot be read. */
function tierFeeSats(tierFeeBtc: unknown): number | null {
    if (tierFeeBtc === null || tierFeeBtc === undefined || tierFeeBtc === '') return 0;
    const feeSats = btcToSats(tierFeeBtc);
    return feeSats === null || feeSats < 0 ? null : feeSats;
}

/** Whole sats as BTC with at most eight decimals, the form the quote request takes. */
export function satsToBtc(sats: number): number {
    return Number((sats / SATS_PER_BTC).toFixed(8));
}

/**
 * The sats to ask Strike for. The quote is requested with the fee policy INCLUSIVE, so the fee
 * comes out of this figure. `takeFeeOff` is the review screen's rule: the tier's estimated fee is
 * taken off first, except after the amount was edited (and MAX was not chosen).
 * Null when the amount or the fee cannot be read.
 */
export function strikeOnchainRequestSats(shownSats: number | null, tierFeeBtc: unknown, takeFeeOff: boolean): number | null {
    if (shownSats === null || !Number.isFinite(shownSats) || shownSats <= 0) return null;
    if (!takeFeeOff) return shownSats;
    const feeSats = tierFeeSats(tierFeeBtc);
    return feeSats === null ? null : shownSats - feeSats;
}

export type StrikeQuoteCheck =
    | { verdict: 'ok'; quotedSats: number }
    | { verdict: 'differs'; quotedSats: number }
    | { verdict: 'unreadable' };

/**
 * Whether a Strike on-chain quote may be executed for the amount on the screen.
 *
 * `totalAmount` is what Strike says the sender will spend. It has to be in BTC, no more than the
 * sats shown, and no less than the sats shown minus the fee of the tier the quote was asked with
 * (the fee the request may have taken off). A quote this cannot read is not paid.
 */
export function checkStrikeOnchainQuote(quote: unknown, shownSats: number | null, tierFeeBtc: unknown): StrikeQuoteCheck {
    if (shownSats === null || !Number.isFinite(shownSats) || shownSats <= 0) return { verdict: 'unreadable' };
    if (!quote || typeof quote !== 'object') return { verdict: 'unreadable' };
    const total = (quote as { totalAmount?: { amount?: unknown; currency?: unknown } }).totalAmount;
    if (!total || String(total.currency ?? '').toUpperCase() !== 'BTC') return { verdict: 'unreadable' };
    const quotedSats = btcToSats(total.amount);
    if (quotedSats === null || quotedSats <= 0) return { verdict: 'unreadable' };
    const feeSats = tierFeeSats(tierFeeBtc);
    if (feeSats === null) return { verdict: 'unreadable' };
    if (quotedSats > shownSats) return { verdict: 'differs', quotedSats };
    if (quotedSats < shownSats - feeSats - 1) return { verdict: 'differs', quotedSats };
    return { verdict: 'ok', quotedSats };
}
