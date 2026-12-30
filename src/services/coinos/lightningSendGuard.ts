/**
 * A CoinOS Lightning payment whose answer never arrived.
 *
 * `POST /payments` takes the amount from the account and then pays over
 * Lightning, which can take longer than the app waits for the answer. When the
 * app stops waiting (the 45 second limit in sendLightningPayment), when the
 * connection fails at that step, or when a gateway in front of CoinOS answers
 * instead of CoinOS, the payment may still complete. That is "not confirmed",
 * never "failed". A send to a Lightning address asks for a new invoice on
 * every try, so a second try is a second payment.
 *
 * Same reasoning as the on-chain guard in ./withdrawGuard, and the same rule
 * the swap flow applies in services/lightningSwap/providers/coinos.ts.
 *
 * Everything here is pure, so the decisions can be tested without the API
 * layer or a device.
 */
import { isNetworkShapedFailure } from './withdrawGuard';

/** Error thrown when a Lightning payment's outcome is UNKNOWN rather than failed. */
export type CoinosLightningSendNotConfirmedError = Error & {
    coinosLightningSendNotConfirmed: true;
};

export function markLightningSendNotConfirmed(): CoinosLightningSendNotConfirmedError {
    const e = new Error('CoinOS did not confirm the Lightning payment') as CoinosLightningSendNotConfirmedError;
    e.coinosLightningSendNotConfirmed = true;
    return e;
}

/** True when the outcome is unknown and trying again risks paying twice. */
export function isCoinosLightningSendNotConfirmed(err: unknown): boolean {
    return (
        !!err &&
        (err as { coinosLightningSendNotConfirmed?: boolean }).coinosLightningSendNotConfirmed === true
    );
}

/**
 * An error thrown at the payment request itself: the app stopped waiting, or
 * the connection failed. Either way the request may have reached CoinOS. An
 * error raised before the request goes out (no session, say) is not that.
 */
export function lightningSendErrorLeavesOutcomeUnknown(err: unknown): boolean {
    if (!err) return false;
    if (isCoinosLightningSendNotConfirmed(err)) return true;
    if ((err as Error)?.name === 'AbortError') return true;
    return isNetworkShapedFailure(err);
}

/** A status a gateway in front of CoinOS answers with, not CoinOS itself. */
export function isGatewayStatus(status: unknown): boolean {
    const s = Number(status);
    return s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 527);
}

const GATEWAY_TEXT = /error code:\s*(\d{3})/i;

/**
 * The same question for an answer that did arrive, as sendLightningPayment
 * returns it: the body as text, without the status.
 *
 * CoinOS answers a payment with JSON and a refusal with a plain sentence. Three
 * shapes are neither, and each means CoinOS's own answer did not arrive:
 * a gateway's short "error code: 504" text, an HTML error page, and an empty
 * body. A refusal CoinOS wrote itself is a clean failure and is not matched,
 * whatever words it contains.
 */
export function lightningSendAnswerLeavesOutcomeUnknown(answer: unknown): boolean {
    if (typeof answer !== 'string') return false;
    const text = answer.trim();
    if (!text) return true;
    if (text.startsWith('<')) return true;
    if (text.startsWith('{')) return false;
    const match = GATEWAY_TEXT.exec(text);
    return !!match && isGatewayStatus(match[1]);
}
