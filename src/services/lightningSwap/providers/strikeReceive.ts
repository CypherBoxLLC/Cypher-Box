/**
 * Whether a Strike account can take a Lightning payment in, and what Strike
 * means when it refuses to write an invoice.
 *
 * From a phone run on 2026-12-25: a USDT swap paying into Strike failed at the
 * review with Strike's raw API text, "Recipient is currently unable to receive
 * payments". That is Strike's 422 INVALID_RECIPIENT answer to a receive
 * request, and the account's own profile had said as much beforehand
 * (`canReceive: false`). So the account is asked first, and a refusal that
 * still comes back is told in our words, with Strike's code kept for the
 * event log and support.
 *
 * Pure, so the readings can be tested against Strike's documented shapes.
 */
import loc from '../../../../loc';

/** The part of GET /accounts/profile this reads. */
export type StrikeProfileReceive = {
    readonly canReceive?: boolean;
    readonly currencies?: ReadonlyArray<{
        readonly currency?: string;
        readonly isAvailable?: boolean;
        readonly isInvoiceable?: boolean;
    }>;
};

/**
 * Why this account cannot receive bitcoin over Lightning right now, or null
 * when it can.
 *
 * Only a plain "no" counts: a profile that is missing, or that leaves the
 * fields out, is not read as a refusal, since the receive request itself
 * will say so and the mapping below tells it.
 */
export function strikeReceiveProblem(profile: StrikeProfileReceive | null | undefined): string | null {
    if (!profile) return null;
    const t = loc.cypherbox.services.lightning_swap;
    if (profile.canReceive === false) return t.strike_cannot_receive;
    const btc = profile.currencies?.find((c) => c.currency === 'BTC');
    if (btc && (btc.isInvoiceable === false || btc.isAvailable === false)) return t.strike_cannot_receive;
    return null;
}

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
