/**
 * The amount of a Strike on-chain send.
 *
 * The review screen shows an amount in sats, asks Strike for a quote in BTC, and the swipe executes
 * that quote. The amount asked for comes from the sats on the screen and from nothing else, and the
 * quote is compared with the screen once more before it is executed.
 *
 * No exchange rate takes part in either step. A rate belongs to one currency and is written
 * differently from one locale to the next, and an amount the user already typed in sats needs
 * neither. The rate the screen keeps for its fiat lines is a number from the start.
 */
import fs from 'fs';
import path from 'path';

import {
    btcToSats,
    checkStrikeOnchainQuote,
    satsToBtc,
    strikeOnchainRequestSats,
    strikeSendSats,
} from '../../src/helpers/strikeOnchainAmount';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const en = require('../../loc/en.json');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ar = require('../../loc/ar.json');

const quoteSpending = (btc: string, currency = 'BTC') => ({
    paymentQuoteId: 'quote-1',
    amount: { amount: btc, currency },
    totalAmount: { amount: btc, currency },
});

describe('the sats a Strike send shows', () => {
    it('is the typed amount when sats were typed', () => {
        expect(strikeSendSats(true, '10000', '4.86')).toBe(10000);
    });

    it('is the converted amount when fiat was typed', () => {
        expect(strikeSendSats(false, '4.86', '9990.41')).toBe(9990);
    });

    it('takes a number as well as keyboard text', () => {
        expect(strikeSendSats(true, 10000, 4.86)).toBe(10000);
    });

    it.each([
        ['an empty field', ''],
        ['nothing', undefined],
        ['null', null],
        ['zero', '0'],
        ['a negative number', '-5'],
        ['text', 'abc'],
        ['a figure with separators', '10,000'],
    ])('is not read from %s', (_label, raw) => {
        expect(strikeSendSats(true, raw, '4.86')).toBeNull();
    });
});

describe('the amount asked of Strike', () => {
    const tierFee = '0.00000600';

    it('is the sats on the screen less the tier fee', () => {
        expect(strikeOnchainRequestSats(10000, tierFee, true)).toBe(9400);
        expect(satsToBtc(9400)).toBe(0.000094);
    });

    it('is the sats on the screen as they are after the amount was edited', () => {
        expect(strikeOnchainRequestSats(10000, tierFee, false)).toBe(10000);
        expect(satsToBtc(10000)).toBe(0.0001);
    });

    it('takes a free tier as a fee of zero', () => {
        expect(strikeOnchainRequestSats(10000, '0', true)).toBe(10000);
    });

    it('is not worked out without an amount', () => {
        expect(strikeOnchainRequestSats(null, tierFee, true)).toBeNull();
    });

    it('takes a tier that lists no fee as a fee of zero', () => {
        expect(strikeOnchainRequestSats(10000, undefined, true)).toBe(10000);
    });

    it('is not worked out when the fee to take off is not a number', () => {
        expect(strikeOnchainRequestSats(10000, 'abc', true)).toBeNull();
        expect(strikeOnchainRequestSats(10000, '-0.00000600', true)).toBeNull();
    });

    it('is written with no more than eight decimals', () => {
        expect(satsToBtc(1)).toBe(0.00000001);
        expect(satsToBtc(123456789)).toBe(1.23456789);
        expect(String(satsToBtc(9400)).length).toBeLessThanOrEqual(10);
    });

    it('reads a BTC figure from Strike back as whole sats', () => {
        expect(btcToSats('0.00009400')).toBe(9400);
        expect(btcToSats(0.0001)).toBe(10000);
        expect(btcToSats('abc')).toBeNull();
        expect(btcToSats(undefined)).toBeNull();
    });
});

describe('the check before the swipe executes a quote', () => {
    const tierFee = '0.00000600';

    it('passes a quote that spends the sats on the screen less the fee', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00009400'), 10000, tierFee)).toEqual({ verdict: 'ok', quotedSats: 9400 });
    });

    it('passes a quote that spends exactly the sats on the screen', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00010000'), 10000, tierFee)).toEqual({ verdict: 'ok', quotedSats: 10000 });
    });

    it('stops a quote that spends many times the sats on the screen', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.01000000'), 10000, tierFee)).toEqual({
            verdict: 'differs',
            quotedSats: 1000000,
        });
    });

    it('stops a quote that spends one sat more than the screen shows', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00010001'), 10000, tierFee).verdict).toBe('differs');
    });

    it('stops a quote that spends about half the sats on the screen', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00005000'), 10000, tierFee)).toEqual({
            verdict: 'differs',
            quotedSats: 5000,
        });
    });

    it('stops a quote that falls short of the screen by more than the fee', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00009398'), 10000, tierFee).verdict).toBe('differs');
    });

    it.each([
        ['no quote', null],
        ['a quote that is not an object', 'quote-1'],
        ['a quote without the amount Strike will spend', { paymentQuoteId: 'quote-1', amount: { amount: '0.00009400', currency: 'BTC' } }],
        ['a quote in another currency', quoteSpending('4.86', 'USD')],
        ['a quote whose amount is not a number', quoteSpending('abc')],
        ['a quote for nothing', quoteSpending('0')],
    ])('does not pay on %s', (_label, quote) => {
        expect(checkStrikeOnchainQuote(quote, 10000, tierFee)).toEqual({ verdict: 'unreadable' });
    });

    it('does not pay when the screen has no amount', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00009400'), null, tierFee)).toEqual({ verdict: 'unreadable' });
    });

    it('does not pay when the fee the quote was asked with is not a number', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00009400'), 10000, 'abc')).toEqual({ verdict: 'unreadable' });
    });

    it('expects the sats on the screen in full when the tier lists no fee', () => {
        expect(checkStrikeOnchainQuote(quoteSpending('0.00010000'), 10000, undefined).verdict).toBe('ok');
        expect(checkStrikeOnchainQuote(quoteSpending('0.00009400'), 10000, undefined).verdict).toBe('differs');
    });
});

describe('the review screen', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../src/screens/ReviewPayment/index.tsx'), 'utf8');
    const between = (from: string, to: string) => {
        const start = source.indexOf(from);
        const end = source.indexOf(to, start + from.length);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        return source.slice(start, end);
    };

    it('does not turn formatted rate text back into a number', () => {
        expect(source).not.toMatch(/\.Rate\.replace\(/);
        // the two functions of the currency module that return text, not a number
        expect(source).not.toMatch(/import \{[^}]*fetchedRate[^}]*\}/i);
        expect(source).not.toMatch(/await (mostRecentFetchedRate|fetchedRate)\(/);
    });

    it('asks Strike for the sats on the screen, with no rate in the sum', () => {
        const quoteRequest = between('const handleStrikeBTCFee', "console.log('paymentQuoteData: '");
        expect(quoteRequest).toContain('strikeOnchainRequestSats(');
        expect(quoteRequest).toContain('strikeSendSats(isSats, value, converted)');
        expect(quoteRequest).toContain('amount: satsToBtc(requestSats)');
        expect(quoteRequest).not.toMatch(/matchedRate/);
    });

    it('checks the quote against the screen before the swipe executes it', () => {
        const check = source.indexOf('checkStrikeOnchainQuote(');
        const execute = source.indexOf('getPaymentQouteByOnChain(payload, paymentQuoteData?.paymentQuoteId)');
        expect(check).toBeGreaterThan(-1);
        expect(execute).toBeGreaterThan(check);
        const lastCheck = source.slice(check, execute);
        expect(lastCheck).toContain("quoteCheck.verdict !== 'ok'");
        expect(lastCheck).toContain('return;');
    });
});

describe('what the user is told when the send is stopped', () => {
    const keys = ['strike_amount_differs_title', 'strike_amount_differs', 'strike_amount_unconfirmed_title', 'strike_amount_unconfirmed'];

    it.each(keys)('%s is there in English and in Arabic', key => {
        expect(typeof en.cypherbox.payments.review_payment[key]).toBe('string');
        expect(typeof ar.cypherbox.payments.review_payment[key]).toBe('string');
        expect(en.cypherbox.payments.review_payment[key].length).toBeGreaterThan(0);
        expect(ar.cypherbox.payments.review_payment[key].length).toBeGreaterThan(0);
    });

    it.each([en, ar])('names both amounts and says nothing was sent', language => {
        const text = language.cypherbox.payments.review_payment.strike_amount_differs;
        expect(text).toContain('{quoted}');
        expect(text).toContain('{shown}');
    });

    it.each(keys)('%s has no dash used as punctuation', key => {
        for (const language of [en, ar]) {
            expect(language.cypherbox.payments.review_payment[key]).not.toMatch(/[\u2013\u2014]/);
        }
    });
});
