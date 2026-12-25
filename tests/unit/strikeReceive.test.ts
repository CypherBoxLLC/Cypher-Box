/**
 * A Strike account that cannot receive, and Strike's refusals to write an
 * invoice, told in our words.
 *
 * What this protects:
 *   - A profile with canReceive false, or a BTC entry that is not
 *     invoiceable, is a refusal before any request goes out; a missing or
 *     silent profile is not.
 *   - Strike's 422 codes INVALID_RECIPIENT, AMOUNT_TOO_LOW and
 *     AMOUNT_TOO_HIGH each get their own line; any other answer gets the
 *     generic one; the code is kept on the error for the log.
 *   - The Strike rail records the refusal with the code and throws our
 *     wording, never Strike's message text.
 *   - The strings exist in both languages with no em dash and English
 *     numerals.
 */

import fs from 'fs';
import path from 'path';

import loc from '../../loc';
import strikeProvider from '../../src/services/lightningSwap/providers/strike';
import { StrikeReceiveError, describeStrikeReceiveRefusal, strikeReceiveProblem } from '../../src/services/lightningSwap/providers/strikeReceive';

const mockCreateInvoice = jest.fn();
const mockRecordEvent = jest.fn();

jest.mock('@Cypher/services/lightningSwap/registry', () => ({ register: jest.fn() }));
jest.mock('@Cypher/api/strikeAPIs', () => ({
    createInvoice: (...args: any[]) => mockCreateInvoice(...args),
    pollStrikePaymentUntilTerminal: jest.fn(),
    sendStrikeLightningPayment: jest.fn(),
}));
jest.mock('@Cypher/stores/authStore', () => ({
    __esModule: true,
    default: { getState: () => ({ isStrikeAuth: true }) },
}));
jest.mock('@Cypher/services/featureFlags', () => ({ isStrikeAllowed: () => true }));
jest.mock('@Cypher/stores/eventLogStore', () => ({ recordEvent: (...args: any[]) => mockRecordEvent(...args) }));
jest.mock('@Cypher/assets/images', () => ({ StrikeFull: 1 }));

const t = loc.cypherbox.services.lightning_swap;

beforeEach(() => {
    mockCreateInvoice.mockReset();
    mockRecordEvent.mockReset();
});

describe('reading whether a Strike account can receive', () => {
    it('refuses on canReceive false, or a BTC entry that is not invoiceable or not available', () => {
        expect(strikeReceiveProblem({ canReceive: false })).toBe(t.strike_cannot_receive);
        expect(strikeReceiveProblem({ canReceive: true, currencies: [{ currency: 'BTC', isInvoiceable: false }] })).toBe(t.strike_cannot_receive);
        expect(strikeReceiveProblem({ canReceive: true, currencies: [{ currency: 'BTC', isAvailable: false }] })).toBe(t.strike_cannot_receive);
    });

    it('lets an account through that says it can receive, or says nothing', () => {
        expect(strikeReceiveProblem({ canReceive: true, currencies: [{ currency: 'BTC', isInvoiceable: true, isAvailable: true }] })).toBeNull();
        expect(strikeReceiveProblem({ canReceive: true, currencies: [{ currency: 'USD', isInvoiceable: false }] })).toBeNull();
        expect(strikeReceiveProblem({})).toBeNull();
        expect(strikeReceiveProblem(null)).toBeNull();
        expect(strikeReceiveProblem(undefined)).toBeNull();
    });
});

describe("telling Strike's refusal to write an invoice", () => {
    it('maps the three codes a user can act on, nested or flat', () => {
        expect(describeStrikeReceiveRefusal({ data: { status: 422, code: 'INVALID_RECIPIENT', message: 'Recipient is currently unable to receive payments' } })).toEqual({
            code: 'INVALID_RECIPIENT',
            message: t.strike_cannot_receive,
        });
        expect(describeStrikeReceiveRefusal({ code: 'AMOUNT_TOO_LOW', message: 'x' })).toEqual({ code: 'AMOUNT_TOO_LOW', message: t.strike_amount_too_low });
        expect(describeStrikeReceiveRefusal({ data: { code: 'AMOUNT_TOO_HIGH' } })).toEqual({ code: 'AMOUNT_TOO_HIGH', message: t.strike_amount_too_high });
    });

    it('gives the generic line for anything else, keeping an unknown code', () => {
        expect(describeStrikeReceiveRefusal({ data: { code: 'RATE_LIMITED', message: 'slow down' } })).toEqual({ code: 'RATE_LIMITED', message: t.strike_no_invoice });
        expect(describeStrikeReceiveRefusal({ data: { message: 'no code at all' } })).toEqual({ code: null, message: t.strike_no_invoice });
        expect(describeStrikeReceiveRefusal(undefined)).toEqual({ code: null, message: t.strike_no_invoice });
    });

    it("is what the Strike rail throws and logs, never Strike's own text", async () => {
        mockCreateInvoice.mockResolvedValue({ data: { status: 422, code: 'INVALID_RECIPIENT', message: 'Recipient is currently unable to receive payments' } });
        const attempt = strikeProvider.createInvoice(53032, 'Swap USDT to bitcoin');
        await expect(attempt).rejects.toBeInstanceOf(StrikeReceiveError);
        await expect(attempt).rejects.toThrow(t.strike_cannot_receive);
        await expect(attempt).rejects.not.toThrow(/Recipient is currently/);
        await attempt.catch((error: StrikeReceiveError) => expect(error.code).toBe('INVALID_RECIPIENT'));
        expect(mockRecordEvent).toHaveBeenCalledWith({
            kind: 'swap-refused',
            wallet: 'strike',
            code: 'INVALID_RECIPIENT',
            text: t.strike_cannot_receive,
            sats: 53032,
        });
    });
});

describe('the Strike rail writing an open invoice', () => {
    it('sends no amount, lands in the bitcoin balance, and gives an outside payer an hour', async () => {
        mockCreateInvoice.mockResolvedValue({ bolt11: { invoice: 'lnbc1openinvoice' } });
        await expect(strikeProvider.createOpenInvoice!()).resolves.toBe('lnbc1openinvoice');
        expect(mockCreateInvoice).toHaveBeenLastCalledWith({
            bolt11: { expiryInSeconds: 3600 },
            targetCurrency: 'BTC',
        });
        expect(mockCreateInvoice.mock.calls[0][0].bolt11).not.toHaveProperty('amount');
    });

    it('tells a refusal in our words and logs it without an amount', async () => {
        mockCreateInvoice.mockResolvedValue({ data: { status: 422, code: 'INVALID_RECIPIENT', message: 'Recipient is currently unable to receive payments' } });
        await expect(strikeProvider.createOpenInvoice!()).rejects.toThrow(t.strike_cannot_receive);
        expect(mockRecordEvent).toHaveBeenCalledWith({ kind: 'swap-refused', wallet: 'strike', code: 'INVALID_RECIPIENT', text: t.strike_cannot_receive });
    });
});

describe('the strings', () => {
    const read = (name: string) =>
        JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'loc', name), 'utf8')).cypherbox.services.lightning_swap as Record<string, string>;
    const en = read('en.json');
    const ar = read('ar.json');

    it.each(['strike_cannot_receive', 'strike_amount_too_low', 'strike_amount_too_high'])('%s exists in both languages, plain', key => {
        expect(typeof en[key]).toBe('string');
        expect(typeof ar[key]).toBe('string');
        expect(ar[key]).not.toMatch(/[\u0660-\u0669]/);
        expect(en[key] + ar[key]).not.toMatch(/\u2014/);
    });
});
