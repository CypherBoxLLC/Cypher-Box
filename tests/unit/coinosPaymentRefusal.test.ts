/**
 * What the CoinOS rail tells the user when CoinOS refuses a Lightning payment.
 *
 * What this protects:
 *   - CoinOS answers a refusal as prose, not a code. The refusals a user can
 *     act on (no route, an expired invoice, an amount outside CoinOS's
 *     limits, an unreadable invoice) are recognised by wording and told in
 *     our words, in English and in Arabic.
 *   - CoinOS's own text is kept on the error, so the log says what CoinOS
 *     said, while the screen shows ours.
 *   - Anything unrecognised still shows CoinOS's text, cut short, inside our
 *     sentence, and an empty answer falls back to the plain failure.
 */

import { CoinosPaymentError, describeCoinosPaymentRefusal } from '../../src/services/lightningSwap/providers/coinosRefusal';
import loc from '../../loc';

describe('describeCoinosPaymentRefusal', () => {
    it('recognises a missing route', () => {
        const refusal = describeCoinosPaymentRefusal('no route found');
        expect(refusal.kind).toBe('no_route');
        expect(refusal.message).toMatch(/could not find a Lightning route/);
        expect(refusal.raw).toBe('no route found');
        expect(describeCoinosPaymentRefusal('Unable to find a route to destination').kind).toBe('no_route');
        expect(describeCoinosPaymentRefusal('FAILURE_REASON_NO_ROUTE').kind).toBe('no_route');
    });

    it('recognises an expired invoice', () => {
        const refusal = describeCoinosPaymentRefusal('invoice expired');
        expect(refusal.kind).toBe('invoice_expired');
        expect(refusal.message).toMatch(/expired/);
    });

    it("recognises an amount outside CoinOS's limits", () => {
        expect(describeCoinosPaymentRefusal('Amount too small').kind).toBe('amount_too_low');
        expect(describeCoinosPaymentRefusal('amount below minimum').kind).toBe('amount_too_low');
        expect(describeCoinosPaymentRefusal('Amount too large').kind).toBe('amount_too_high');
        expect(describeCoinosPaymentRefusal('Limit exceeded').kind).toBe('amount_too_high');
    });

    it('recognises an invoice CoinOS could not read', () => {
        expect(describeCoinosPaymentRefusal('Invalid invoice').kind).toBe('invalid_invoice');
        expect(describeCoinosPaymentRefusal('could not decode payment request').kind).toBe('invalid_invoice');
    });

    it('shows an unrecognised answer, cut short, and falls back when there is none', () => {
        const odd = describeCoinosPaymentRefusal('Something odd happened on our side');
        expect(odd.kind).toBe('unknown');
        expect(odd.message).toBe('CoinOS did not send this payment (Something odd happened on our side).');
        const long = describeCoinosPaymentRefusal('x'.repeat(200));
        expect(long.message).toContain('x'.repeat(80));
        expect(long.message).not.toContain('x'.repeat(81));
        expect(describeCoinosPaymentRefusal(undefined).message).toBe('Coinos payment failed');
        expect(describeCoinosPaymentRefusal('').kind).toBe('unknown');
    });

    it('is told in Arabic when the app is', () => {
        const english = loc.getLanguage();
        try {
            loc.setLanguage('ar');
            const refusal = describeCoinosPaymentRefusal('no route');
            expect(refusal.message).toBe(loc.cypherbox.services.lightning_swap.coinos_pay_no_route);
            expect(refusal.message).toMatch(/Lightning/);
            expect(refusal.message).not.toMatch(/could not find/);
        } finally {
            loc.setLanguage(english);
        }
    });

    it('carries the reading and the raw text on the error, with a message safe to show', () => {
        const error = new CoinosPaymentError(describeCoinosPaymentRefusal('No route to destination'));
        expect(error).toBeInstanceOf(Error);
        expect(error.name).toBe('CoinosPaymentError');
        expect(error.kind).toBe('no_route');
        expect(error.raw).toBe('No route to destination');
        expect(error.message).toMatch(/Lightning route/);
    });
});
