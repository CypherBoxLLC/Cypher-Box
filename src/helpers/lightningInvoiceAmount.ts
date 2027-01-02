import bolt11 from 'bolt11';

/**
 * What a Lightning invoice says about its own amount, as read on this phone.
 *
 * Three answers, not two. "The invoice names no amount" and "the invoice cannot be read" are
 * different things and lead to different screens: for the first the user types an amount, for the
 * second there is nothing the app can honestly show, so the invoice is refused. The screens that
 * send from a Lightning account used to fold the second into the first.
 *
 *  - `amount`:     the invoice asks for `msat`. `sats` is that amount in whole sats, rounded up, so
 *                  a screen that shows whole sats never shows less than the invoice asks for.
 *  - `none`:       a valid invoice that leaves the amount to the payer.
 *  - `unreadable`: not something this app can decode.
 */
export type InvoiceAmount =
    | { kind: 'amount'; msat: bigint; sats: number }
    | { kind: 'none' }
    | { kind: 'unreadable' };

const MSAT_PER_SAT = BigInt(1000);
// 21 million bitcoin, in sats. Nothing above it can be a real amount, and it keeps `sats` well
// inside the range a JavaScript number holds exactly.
const MAX_SATS = BigInt(21_000_000) * BigInt(100_000_000);

export function readInvoiceAmount(invoice: unknown): InvoiceAmount {
    const text = typeof invoice === 'string' ? invoice.trim() : '';
    if (!text) return { kind: 'unreadable' };

    let millisatoshis: unknown;
    try {
        millisatoshis = bolt11.decode(text).millisatoshis;
    } catch (_) {
        return { kind: 'unreadable' };
    }

    if (millisatoshis === null || millisatoshis === undefined) return { kind: 'none' };
    if (typeof millisatoshis !== 'string' || !/^\d+$/.test(millisatoshis)) return { kind: 'unreadable' };

    const msat = BigInt(millisatoshis);
    if (msat === BigInt(0)) return { kind: 'none' };

    const sats = (msat + MSAT_PER_SAT - BigInt(1)) / MSAT_PER_SAT;
    if (sats > MAX_SATS) return { kind: 'unreadable' };
    return { kind: 'amount', msat, sats: Number(sats) };
}

/**
 * True when `shownSats`, the amount a screen shows the user, is the amount the invoice asks for.
 *
 * To the sat: an invoice can ask for a fraction of a sat and the screens show whole sats, so a
 * difference smaller than one sat passes. One sat or more does not. Always false for an invoice
 * without an amount of its own and for one that cannot be read.
 */
export function invoiceAmountIsShown(read: InvoiceAmount, shownSats: unknown): boolean {
    if (read.kind !== 'amount') return false;
    if (typeof shownSats !== 'number' || !Number.isFinite(shownSats) || shownSats <= 0) return false;
    const shownMsat = Math.round(shownSats * 1000);
    if (!Number.isSafeInteger(shownMsat)) return false;
    const difference = BigInt(shownMsat) - read.msat;
    return difference > -MSAT_PER_SAT && difference < MSAT_PER_SAT;
}

/** Why an invoice must not be paid with the amount on screen, or null when it may be. */
export type InvoiceRefusal = 'unreadable' | 'amount_differs' | null;

/**
 * The check to make right before paying a Lightning invoice.
 *
 * An invoice that names its own amount is paid at that amount whatever the user typed, so the
 * amount on screen has to be that amount. An invoice without an amount is paid at what the user
 * typed, and passes. An invoice this app cannot read is refused: there is no amount to show.
 */
export function refusalForInvoice(read: InvoiceAmount, shownSats: unknown): InvoiceRefusal {
    if (read.kind === 'unreadable') return 'unreadable';
    if (read.kind === 'amount' && !invoiceAmountIsShown(read, shownSats)) return 'amount_differs';
    return null;
}

/** The `amount_msat` of a service's decode reply: 0 when it names none, null when it is not a number. */
function replyMsat(value: unknown): bigint | null {
    if (value === undefined || value === null) return BigInt(0);
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
    }
    if (typeof value === 'string') {
        const digits = /^(\d+)(msat)?$/.exec(value.trim());
        return digits ? BigInt(digits[1]) : null;
    }
    return null;
}

/**
 * True when the service that is about to pay reads the same amount in the invoice as this phone.
 *
 * The service decodes the invoice itself and goes by its own reading, so the amount on screen is
 * only the amount that leaves when the two readings are the same number. `decoded` is the service's
 * decode reply for the invoice (CoinOS: `GET /decode/{invoice}`): `valid: true`, and the amount in
 * `amount_msat` when the invoice names one. Anything that is not such a reply counts as a
 * disagreement, so a reply this app does not understand stops the payment instead of passing it.
 */
export function payerReadsSameAmount(read: InvoiceAmount, decoded: unknown): boolean {
    if (read.kind === 'unreadable') return false;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return false;
    const reply = decoded as { valid?: unknown; amount_msat?: unknown };
    if (reply.valid !== true) return false;
    const theirs = replyMsat(reply.amount_msat);
    if (theirs === null) return false;
    const ours = read.kind === 'amount' ? read.msat : BigInt(0);
    return theirs === ours;
}
