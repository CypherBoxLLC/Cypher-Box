/**
 * The amount a Lightning invoice asks for, and whether the screen is showing it.
 *
 * An invoice that names its own amount is paid at that amount, whatever the amount field says. The
 * screens that send from a Lightning account (Send, then ReviewPayment) and the Bark send screen
 * therefore need three answers about an invoice, not two: it names an amount, it names none, or it
 * cannot be read. Only the second one leaves the amount to the user.
 *
 * The invoices are real BOLT11 strings, signed here with a throwaway key, so the decoder under test
 * is the one the app ships.
 */
import bolt11 from 'bolt11';
import fs from 'fs';
import path from 'path';

import {
    invoiceAmountIsShown,
    payerReadsSameAmount,
    readInvoiceAmount,
    refusalForInvoice,
    type InvoiceAmount,
} from '../../src/helpers/lightningInvoiceAmount';

/** Not a wallet key. It only has to produce a signature the decoder accepts. */
const THROWAWAY_KEY = '01'.repeat(32);

/** A signed mainnet invoice for the given amount, or for no amount at all. */
function invoiceFor(amount: { sats: number } | { msat: string } | null): string {
    const data: Record<string, unknown> = {
        timestamp: 1_700_000_000,
        tags: [
            { tagName: 'payment_hash', data: `${'00'.repeat(31)}01` },
            { tagName: 'payment_secret', data: '11'.repeat(32) },
            { tagName: 'description', data: 'test' },
        ],
    };
    if (amount && 'sats' in amount) data.satoshis = amount.sats;
    if (amount && 'msat' in amount) data.millisatoshis = amount.msat;
    const signed = bolt11.sign(bolt11.encode(data as any), THROWAWAY_KEY);
    return signed.paymentRequest as string;
}

const FOR_50000 = invoiceFor({ sats: 50_000 });
const FOR_1000_AND_A_FRACTION = invoiceFor({ msat: '1000999' });
const WITHOUT_AMOUNT = invoiceFor(null);

/** The same invoice with one character of its checksum changed. */
function damaged(invoice: string): string {
    const last = invoice.slice(-1);
    return invoice.slice(0, -1) + (last === 'q' ? 'p' : 'q');
}

const UNREADABLE: InvoiceAmount = { kind: 'unreadable' };
const NONE: InvoiceAmount = { kind: 'none' };

describe('readInvoiceAmount', () => {
    it('reads the amount an invoice names', () => {
        expect(readInvoiceAmount(FOR_50000)).toEqual({ kind: 'amount', msat: BigInt(50_000_000), sats: 50_000 });
    });

    it('rounds a fraction of a sat up, so the screen never shows less than is asked', () => {
        expect(readInvoiceAmount(FOR_1000_AND_A_FRACTION)).toEqual({ kind: 'amount', msat: BigInt(1_000_999), sats: 1001 });
    });

    it('says "none" for a valid invoice that leaves the amount to the payer', () => {
        expect(readInvoiceAmount(WITHOUT_AMOUNT)).toEqual(NONE);
    });

    it('says "unreadable", not "none", for an invoice it cannot decode', () => {
        expect(readInvoiceAmount(damaged(FOR_50000))).toEqual(UNREADABLE);
        expect(readInvoiceAmount(FOR_50000.slice(0, 40))).toEqual(UNREADABLE);
        expect(readInvoiceAmount('lnbc')).toEqual(UNREADABLE);
        expect(readInvoiceAmount('lnbc500u1notaninvoice')).toEqual(UNREADABLE);
    });

    it('says "unreadable" for other things that begin with ln', () => {
        expect(readInvoiceAmount('lnurl1dp68gurn8ghj7um9wfmxjcm99e3k7mf0v9cxj0m385ekvcenxc6r2c35xvukxefcv5mkvv34x5ekzd3ev56nyd3hxqurzepexejxxepnxscrvwfnv9nxzcn9xq6xyefhvgcxxcmyxymnserxfq5fns')).toEqual(UNREADABLE);
        expect(readInvoiceAmount('lno1pgqpvggr3l9u9ppv79mzn7g9v98cf8zw900skucuz53zr5vvjss454zrnyes')).toEqual(UNREADABLE);
    });

    it('says "unreadable" for nothing at all and for anything that is not a string', () => {
        expect(readInvoiceAmount('')).toEqual(UNREADABLE);
        expect(readInvoiceAmount('   ')).toEqual(UNREADABLE);
        expect(readInvoiceAmount(undefined)).toEqual(UNREADABLE);
        expect(readInvoiceAmount(null)).toEqual(UNREADABLE);
        expect(readInvoiceAmount(50_000)).toEqual(UNREADABLE);
    });

    it('ignores surrounding whitespace, which a paste often carries', () => {
        expect(readInvoiceAmount(`  ${FOR_50000}\n`)).toEqual(readInvoiceAmount(FOR_50000));
    });

    it('does not read an invoice with whitespace inside it', () => {
        expect(readInvoiceAmount(`${FOR_50000.slice(0, 30)} ${FOR_50000.slice(30)}`)).toEqual(UNREADABLE);
    });
});

describe('invoiceAmountIsShown', () => {
    const fifty = readInvoiceAmount(FOR_50000);
    const fraction = readInvoiceAmount(FOR_1000_AND_A_FRACTION);

    it('is true when the screen shows the amount the invoice asks for', () => {
        expect(invoiceAmountIsShown(fifty, 50_000)).toBe(true);
    });

    it('is false when the screen shows another amount, more or less', () => {
        expect(invoiceAmountIsShown(fifty, 1_000)).toBe(false);
        expect(invoiceAmountIsShown(fifty, 49_999)).toBe(false);
        expect(invoiceAmountIsShown(fifty, 50_001)).toBe(false);
        expect(invoiceAmountIsShown(fifty, 500_000)).toBe(false);
    });

    it('lets a difference smaller than one sat pass, for an invoice that asks for a fraction', () => {
        expect(invoiceAmountIsShown(fraction, 1000)).toBe(true);
        expect(invoiceAmountIsShown(fraction, 1000.999)).toBe(true);
        expect(invoiceAmountIsShown(fraction, 1001)).toBe(true);
        expect(invoiceAmountIsShown(fraction, 999)).toBe(false);
        expect(invoiceAmountIsShown(fraction, 1002)).toBe(false);
    });

    it('is false for an invoice without an amount and for one that cannot be read', () => {
        expect(invoiceAmountIsShown(NONE, 50_000)).toBe(false);
        expect(invoiceAmountIsShown(UNREADABLE, 50_000)).toBe(false);
    });

    it('is false when the screen has no usable amount', () => {
        for (const shown of [0, -50_000, NaN, Infinity, '50000', undefined, null]) {
            expect(invoiceAmountIsShown(fifty, shown)).toBe(false);
        }
    });
});

describe('refusalForInvoice', () => {
    it('passes an invoice whose amount is the amount on screen', () => {
        expect(refusalForInvoice(readInvoiceAmount(FOR_50000), 50_000)).toBeNull();
    });

    it('passes an invoice without an amount: the typed amount is what is paid', () => {
        expect(refusalForInvoice(readInvoiceAmount(WITHOUT_AMOUNT), 1_000)).toBeNull();
    });

    it('refuses an invoice whose amount is not the amount on screen', () => {
        expect(refusalForInvoice(readInvoiceAmount(FOR_50000), 1_000)).toBe('amount_differs');
        expect(refusalForInvoice(readInvoiceAmount(FOR_50000), NaN)).toBe('amount_differs');
    });

    it('refuses an invoice that cannot be read, whatever the screen shows', () => {
        expect(refusalForInvoice(readInvoiceAmount(damaged(FOR_50000)), 50_000)).toBe('unreadable');
        expect(refusalForInvoice(readInvoiceAmount(damaged(WITHOUT_AMOUNT)), 1_000)).toBe('unreadable');
    });
});

describe('payerReadsSameAmount', () => {
    const fifty = readInvoiceAmount(FOR_50000);

    it('is true when the payer reads the same amount', () => {
        expect(payerReadsSameAmount(fifty, { valid: true, amount_msat: 50_000_000 })).toBe(true);
        expect(payerReadsSameAmount(fifty, { valid: true, amount_msat: '50000000' })).toBe(true);
        expect(payerReadsSameAmount(fifty, { valid: true, amount_msat: '50000000msat' })).toBe(true);
    });

    it('is true when neither reads an amount', () => {
        expect(payerReadsSameAmount(NONE, { valid: true })).toBe(true);
        expect(payerReadsSameAmount(NONE, { valid: true, amount_msat: null })).toBe(true);
        expect(payerReadsSameAmount(NONE, { valid: true, amount_msat: 0 })).toBe(true);
    });

    it('is false when the payer reads another amount', () => {
        expect(payerReadsSameAmount(fifty, { valid: true, amount_msat: 50_000_001 })).toBe(false);
        expect(payerReadsSameAmount(fifty, { valid: true, amount_msat: 500_000_000 })).toBe(false);
    });

    it('is false when only one of the two reads an amount', () => {
        expect(payerReadsSameAmount(NONE, { valid: true, amount_msat: 50_000_000 })).toBe(false);
        expect(payerReadsSameAmount(fifty, { valid: true })).toBe(false);
    });

    it('is false for an invoice this phone cannot read, whatever the payer says', () => {
        expect(payerReadsSameAmount(UNREADABLE, { valid: true, amount_msat: 50_000_000 })).toBe(false);
        expect(payerReadsSameAmount(UNREADABLE, { valid: true })).toBe(false);
    });

    it('is false for a reply that is not a decode of a valid invoice', () => {
        expect(payerReadsSameAmount(NONE, { valid: false })).toBe(false);
        expect(payerReadsSameAmount(NONE, {})).toBe(false);
        expect(payerReadsSameAmount(NONE, { message: 'not found' })).toBe(false);
        expect(payerReadsSameAmount(fifty, { amount_msat: 50_000_000 })).toBe(false);
        for (const reply of [null, undefined, '', 'ok', 50_000_000, [], [{ valid: true }]]) {
            expect(payerReadsSameAmount(NONE, reply)).toBe(false);
        }
    });

    it('is false for an amount it cannot take as a whole number of millisats', () => {
        for (const amount_msat of [50_000_000.5, -50_000_000, NaN, Infinity, 2 ** 60, '50000000sat', '5e7', {}, true]) {
            expect(payerReadsSameAmount(fifty, { valid: true, amount_msat })).toBe(false);
            expect(payerReadsSameAmount(NONE, { valid: true, amount_msat })).toBe(false);
        }
    });
});

describe('the screens that pay a Lightning invoice', () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
    const send = read('src/screens/Send/index.tsx');
    const review = read('src/screens/ReviewPayment/index.tsx');
    const barkSend = read('src/screens/Ark/ArkSendScreen/index.tsx');

    it('read the invoice through the one shared reader, not with a decoder of their own', () => {
        for (const source of [send, review, barkSend]) {
            expect(source).toContain('readInvoiceAmount(');
            expect(source).not.toMatch(/from ['"]bolt11['"]/);
            expect(source).not.toContain('bolt11.decode(');
        }
    });

    it('Send refuses an invoice it cannot read instead of asking for an amount', () => {
        expect(send).toContain("invoice.kind === 'unreadable'");
        expect(send).toContain('loc.cypherbox.payments.common.invoice_unreadable');
    });

    it('the review checks the invoice against the amount on screen before either account pays', () => {
        const lightningBranch = review.slice(review.indexOf('} else if (startsWithLn(to)) { //lightening invoice'));
        const check = lightningBranch.indexOf('refusalForInvoice(invoice, Number(isSats ? value : converted))');
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(lightningBranch.indexOf('sendLightningPayment('));
        expect(check).toBeLessThan(lightningBranch.indexOf('getPaymentQouteByLighteningURL('));
    });

    it('the review asks CoinOS how it reads the invoice before CoinOS pays it', () => {
        const lightningBranch = review.slice(review.indexOf('} else if (startsWithLn(to)) { //lightening invoice'));
        const asked = lightningBranch.indexOf('getInvoiceByLightening(invoiceText)');
        const compared = lightningBranch.indexOf('payerReadsSameAmount(invoice, coinosReading)');
        const paid = lightningBranch.indexOf('sendLightningPayment(invoiceText, note, amount)');
        expect(asked).toBeGreaterThan(-1);
        expect(compared).toBeGreaterThan(asked);
        expect(paid).toBeGreaterThan(compared);
    });

    it('the Bark send screen keeps its button off for an invoice it cannot read', () => {
        expect(barkSend).toMatch(/const canProceed = [^;]*!invoiceUnreadable/);
    });
});

describe('the messages', () => {
    const keys = [
        'invoice_unreadable_title',
        'invoice_unreadable',
        'invoice_amount_differs_title',
        'invoice_amount_differs',
        'invoice_check_failed_title',
        'invoice_check_failed',
        'invoice_amount_unconfirmed',
        'invoice_sets_amount',
    ];

    it.each(['en', 'ar'])('exist in %s, with the amount where one is named', language => {
        const strings = JSON.parse(fs.readFileSync(path.join(__dirname, '../../loc', `${language}.json`), 'utf8'));
        const common = strings.cypherbox.payments.common;
        for (const key of keys) {
            expect(typeof common[key]).toBe('string');
            expect(common[key].length).toBeGreaterThan(0);
        }
        expect(common.invoice_amount_differs).toContain('{sats}');
        expect(common.invoice_sets_amount).toContain('{sats}');
    });
});
