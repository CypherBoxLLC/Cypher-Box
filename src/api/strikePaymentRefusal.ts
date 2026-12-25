/**
 * What Strike means when it refuses to quote a Lightning payment.
 *
 * Strike answers a payment quote it will not make with a 422 whose body is
 * `{ data: { status, code, message } }` (some paths flatten it to `{ code,
 * message }`). The app used to show the raw body behind "Strike quote error:
 * 422", which is written for developers. The codes a user can act on get our
 * wording; the rest get the generic line with the code kept for the event
 * log and support.
 *
 * Found on a phone on 2026-12-25: a sale from Strike was refused with
 * BALANCE_TOO_LOW on an account that held the sats, because the quote named
 * no source currency and Strike drew on the account's default cash balance.
 * The quote now pays from the bitcoin balance; this file is what the user
 * reads when Strike still says no.
 *
 * Pure, so the readings can be tested against Strike's documented shapes.
 */
import loc from '../../loc';

export type StrikePaymentRefusal = {
    /** Strike's code when it gave one, for the log; never shown as such. */
    readonly code: string | null;
    /** The HTTP status Strike answered with. */
    readonly status: number;
    /** What the user is told. */
    readonly message: string;
};

/** Read Strike's error code out of a response body, JSON text or parsed. */
function codeOf(body: unknown): string | null {
    let parsed: unknown = body;
    if (typeof body === 'string') {
        try {
            parsed = JSON.parse(body);
        } catch {
            return null;
        }
    }
    const shape = (parsed ?? {}) as { data?: { code?: unknown }; code?: unknown };
    const raw = shape.data?.code ?? shape.code;
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** What Strike meant by a payment quote it refused. */
export function describeStrikePaymentRefusal(status: number, body: unknown): StrikePaymentRefusal {
    const t = loc.cypherbox.services.strike_api;
    const code = codeOf(body);
    switch (code) {
        case 'BALANCE_TOO_LOW':
            return { code, status, message: t.pay_balance_too_low };
        case 'AMOUNT_TOO_LOW':
            return { code, status, message: t.pay_amount_too_low };
        case 'AMOUNT_TOO_HIGH':
            return { code, status, message: t.pay_amount_too_high };
        case 'LN_ROUTE_NOT_FOUND':
            return { code, status, message: t.pay_no_route };
        case 'INVALID_STATE_FOR_INVOICE_EXPIRED':
            return { code, status, message: t.pay_invoice_expired };
        default:
            return { code, status, message: String(loc.formatString(t.pay_refused, { reason: code ?? String(status) })) };
    }
}

/** Thrown when Strike refuses to quote a payment. The message is safe to show. */
export class StrikePaymentError extends Error {
    readonly code: string | null;
    readonly status: number;

    constructor(refusal: StrikePaymentRefusal) {
        super(refusal.message);
        this.name = 'StrikePaymentError';
        this.code = refusal.code;
        this.status = refusal.status;
    }
}
