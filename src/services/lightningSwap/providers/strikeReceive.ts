/**
 * What Strike means when it refuses to write an invoice.
 *
 * From a phone run on 2026-12-25: a swap paying into Strike failed with
 * Strike's raw API text, "Recipient is currently unable to receive payments",
 * its 422 INVALID_RECIPIENT answer to a receive request. The Lightning swap
 * engine still asks Strike for invoices, so a refusal is told in our words,
 * with Strike's code kept for the event log and support.
 *
 * Pure, so the readings can be tested against Strike's documented shapes.
 */
import loc from '../../../../loc';

/** Strike's codes on a receive request that mean something to the user (422 responses). */
export type StrikeReceiveCode = 'INVALID_RECIPIENT' | 'AMOUNT_TOO_LOW' | 'AMOUNT_TOO_HIGH';

export type StrikeReceiveRefusal = {
    /** Strike's code when it gave one, for the log; never shown as such. */
    readonly code: string | null;
    /** What the user is told. */
    readonly message: string;
};

/**
 * What Strike meant by a receive request that returned no invoice.
 *
 * Strike's error body is `{ data: { status, code, message } }`; some paths
 * flatten it to `{ code, message }`. The three codes a user can act on get
 * our wording; anything else gets the generic line, since Strike's message
 * text is written for developers.
 */
export function describeStrikeReceiveRefusal(response: unknown): StrikeReceiveRefusal {
    const t = loc.cypherbox.services.lightning_swap;
    const body = (response ?? {}) as { data?: { code?: unknown }; code?: unknown };
    const raw = body.data?.code ?? body.code;
    const code = typeof raw === 'string' && raw.length > 0 ? raw : null;
    switch (code) {
        case 'INVALID_RECIPIENT':
            return { code, message: t.strike_cannot_receive };
        case 'AMOUNT_TOO_LOW':
            return { code, message: t.strike_amount_too_low };
        case 'AMOUNT_TOO_HIGH':
            return { code, message: t.strike_amount_too_high };
        default:
            return { code, message: t.strike_no_invoice };
    }
}

/** Thrown by the Strike rail when a receive request returns no invoice. The message is safe to show. */
export class StrikeReceiveError extends Error {
    readonly code: string | null;

    constructor(refusal: StrikeReceiveRefusal) {
        super(refusal.message);
        this.name = 'StrikeReceiveError';
        this.code = refusal.code;
    }
}
