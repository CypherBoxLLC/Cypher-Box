/**
 * A payment Strike pays for a swap or a sale: it is drawn from the bitcoin
 * balance, and a refusal is told in our words.
 *
 * What this protects:
 *   - The payment quote names sourceCurrency BTC. Left out, Strike draws on
 *     the account's default currency, and a fiat-default account holding
 *     its sats in the Bitcoin balance was refused with BALANCE_TOO_LOW on
 *     2026-12-25 while it held the sats.
 *   - Strike's 422 codes a user can act on each get their own line; any
 *     other answer gets the generic one with the code; the code and status
 *     stay on the error for the log.
 *   - A 401 still expires the session rather than reading as a refusal.
 *   - The strings exist in both languages with no em dash.
 */

import fs from 'fs';
import path from 'path';

import loc from '../../loc';
import { sendStrikeLightningPayment } from '../../src/api/strikeAPIs';
import { StrikePaymentError, describeStrikePaymentRefusal } from '../../src/api/strikePaymentRefusal';

const mockExpireStrikeSession = jest.fn();

jest.mock('@Cypher/stores/authStore', () => ({
    __esModule: true,
    default: { getState: () => ({ strikeToken: 'token' }) },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }));
jest.mock('react-native-simple-toast', () => ({ show: jest.fn(), SHORT: 0, LONG: 1 }));
jest.mock('react-native-app-auth', () => ({ revoke: jest.fn() }));
jest.mock('uuid', () => ({ v4: () => 'idempotency-key' }));
jest.mock('../../src/services/sessionExpiry', () => ({ expireStrikeSession: (...args: any[]) => mockExpireStrikeSession(...args) }));

const t = loc.cypherbox.services.strike_api;
let fetchMock: jest.Mock;

beforeEach(() => {
    fetchMock = jest.fn();
    (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
    mockExpireStrikeSession.mockReset();
});

const refused = (code: string) => ({
    ok: false,
    status: 422,
    text: async () => JSON.stringify({ data: { status: 422, code, message: 'developer text' } }),
});

describe('the Strike payment quote', () => {
    it('pays from the bitcoin balance, with the invoice and no amount override', async () => {
        fetchMock
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ paymentQuoteId: 'q1' }) })
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ state: 'COMPLETED', paymentId: 'p1' }) });
        await sendStrikeLightningPayment('lnbc1invoice');
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toContain('/payment-quotes/lightning');
        expect(JSON.parse(init.body)).toEqual({ lnInvoice: 'lnbc1invoice', sourceCurrency: 'BTC' });
        expect(fetchMock.mock.calls[1][0]).toContain('/payment-quotes/q1/execute');
    });

    it("tells a refusal in our words, never Strike's text, and keeps the code and status", async () => {
        fetchMock.mockResolvedValueOnce(refused('BALANCE_TOO_LOW'));
        const attempt = sendStrikeLightningPayment('lnbc1invoice');
        await expect(attempt).rejects.toBeInstanceOf(StrikePaymentError);
        await expect(attempt).rejects.toThrow(t.pay_balance_too_low);
        await expect(attempt).rejects.not.toThrow(/developer text|quote error/);
        await attempt.catch((error: StrikePaymentError) => {
            expect(error.code).toBe('BALANCE_TOO_LOW');
            expect(error.status).toBe(422);
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(mockExpireStrikeSession).not.toHaveBeenCalled();
    });

    it('still expires the session on a 401 instead of reading it as a refusal', async () => {
        fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: async () => '' });
        await expect(sendStrikeLightningPayment('lnbc1invoice')).rejects.toThrow(t.session_expired);
        expect(mockExpireStrikeSession).toHaveBeenCalledTimes(1);
    });
});

describe("telling Strike's payment refusal", () => {
    it('maps the codes a user can act on, from a JSON body or a parsed one, nested or flat', () => {
        expect(describeStrikePaymentRefusal(422, JSON.stringify({ data: { code: 'BALANCE_TOO_LOW' } })).message).toBe(t.pay_balance_too_low);
        expect(describeStrikePaymentRefusal(422, { code: 'AMOUNT_TOO_LOW' }).message).toBe(t.pay_amount_too_low);
        expect(describeStrikePaymentRefusal(422, { data: { code: 'AMOUNT_TOO_HIGH' } }).message).toBe(t.pay_amount_too_high);
        expect(describeStrikePaymentRefusal(422, { data: { code: 'LN_ROUTE_NOT_FOUND' } }).message).toBe(t.pay_no_route);
        expect(describeStrikePaymentRefusal(422, { data: { code: 'INVALID_STATE_FOR_INVOICE_EXPIRED' } }).message).toBe(t.pay_invoice_expired);
    });

    it('gives the generic line with the code for anything else, and the status when there is no code', () => {
        expect(describeStrikePaymentRefusal(422, { data: { code: 'RATE_LIMITED' } })).toEqual({
            code: 'RATE_LIMITED',
            status: 422,
            message: 'Strike did not accept this payment (RATE_LIMITED).',
        });
        expect(describeStrikePaymentRefusal(500, 'not json')).toEqual({ code: null, status: 500, message: 'Strike did not accept this payment (500).' });
        expect(describeStrikePaymentRefusal(400, '').code).toBeNull();
    });
});

describe('the strings', () => {
    const keys = ['pay_balance_too_low', 'pay_amount_too_low', 'pay_amount_too_high', 'pay_no_route', 'pay_invoice_expired', 'pay_refused'] as const;
    it('exist in English and Arabic without em dashes, and the generic one carries its placeholder', () => {
        for (const lang of ['en', 'ar']) {
            const strings = JSON.parse(fs.readFileSync(path.join(__dirname, '../../loc', `${lang}.json`), 'utf8')).cypherbox.services.strike_api;
            for (const key of keys) {
                expect(typeof strings[key]).toBe('string');
                expect(strings[key]).not.toMatch(/\u2014/);
            }
            expect(strings.pay_refused).toContain('{reason}');
        }
    });
});
