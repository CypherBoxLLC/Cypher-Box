/**
 * What CoinOS means when it refuses to send a Lightning payment.
 *
 * CoinOS has no error codes: POST /payments answers a refusal as a plain
 * text body or `{ message }`, written for its own screens ("Insufficient
 * funds", "no route", an expired invoice). A USDT sale paid from CoinOS
 * shows that text on the progress screen and keeps it in history, so the
 * refusals a user can act on are recognised by wording and told in ours,
 * with CoinOS's own text kept on the error for the log. An insufficient
 * balance is handled before this, since CoinOS names the figures there.
 *
 * Pure, so the readings can be tested against the texts CoinOS has sent.
 */
import loc from '../../../../loc';

export type CoinosRefusalKind = 'no_route' | 'invoice_expired' | 'amount_too_low' | 'amount_too_high' | 'invalid_invoice' | 'unknown';

export type CoinosPaymentRefusal = {
    /** What was recognised; `unknown` when nothing was. Logged in place of a code. */
    readonly kind: CoinosRefusalKind;
    /** CoinOS's own text, for the log; never shown as such. */
    readonly raw: string;
    /** What the user is told. */
    readonly message: string;
};

const NO_ROUTE_RX = /no[ _]route|route not found|unable to find a route|could not find.*route|no path|failed to find a path/i;
const EXPIRED_RX = /expired|expiry|too late/i;
const TOO_LOW_RX = /too (small|low)|below (the )?minimum|minimum (amount|is)/i;
const TOO_HIGH_RX = /too (large|high|big)|above (the )?maximum|exceeds (the )?(maximum|limit)|maximum (amount|is)|limit exceeded/i;
const INVALID_INVOICE_RX = /invalid (invoice|payment request|bolt ?11)|malformed|could not decode|unable to decode|not a valid/i;

/** What CoinOS meant by a payment it refused. */
export function describeCoinosPaymentRefusal(rawText: unknown): CoinosPaymentRefusal {
    const t = loc.cypherbox.services.lightning_swap;
    const raw = typeof rawText === 'string' ? rawText.trim() : '';
    const told = (kind: CoinosRefusalKind, message: string): CoinosPaymentRefusal => ({ kind, raw, message });
    if (NO_ROUTE_RX.test(raw)) return told('no_route', t.coinos_pay_no_route);
    if (EXPIRED_RX.test(raw)) return told('invoice_expired', t.coinos_pay_invoice_expired);
    if (TOO_LOW_RX.test(raw)) return told('amount_too_low', t.coinos_pay_amount_too_low);
    if (TOO_HIGH_RX.test(raw)) return told('amount_too_high', t.coinos_pay_amount_too_high);
    if (INVALID_INVOICE_RX.test(raw)) return told('invalid_invoice', t.coinos_pay_invalid_invoice);
    return told('unknown', raw ? String(loc.formatString(t.coinos_pay_refused, { reason: raw.slice(0, 80) })) : t.coinos_payment_failed);
}

/** Thrown by the CoinOS rail when a payment is refused. The message is safe to show. */
export class CoinosPaymentError extends Error {
    readonly kind: CoinosRefusalKind;
    readonly raw: string;

    constructor(refusal: CoinosPaymentRefusal) {
        super(refusal.message);
        this.name = 'CoinosPaymentError';
        this.kind = refusal.kind;
        this.raw = refusal.raw;
    }
}
