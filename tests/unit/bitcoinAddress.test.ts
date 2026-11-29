/**
 * Which destinations count as a Bitcoin on-chain address.
 *
 * The screens that send from a Lightning account (Send, then ReviewPayment) used to decide this with
 * "does it start with bc". The older base58 formats (1... and 3...) begin differently, so they
 * passed the Send screen's own validation and were then refused from Strike, or carried into the
 * review as a Liquid address from CoinOS. The Home screen's scanner also lower-cased whatever it
 * read, which turns a base58 address into a different, invalid string.
 */
import b58 from 'bs58check';
import fs from 'fs';
import path from 'path';

import { isBitcoinOnchainAddress, normalizeSendDestination } from '../../src/helpers/bitcoinAddress';

// Published example addresses, one per format.
const P2PKH = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
const P2SH = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
const P2WPKH = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const P2WSH = 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3';
const P2TR = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const P2WPKH_CAPITALS = 'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4';

describe('isBitcoinOnchainAddress', () => {
    it('accepts every standard mainnet format, including the older 1... and 3... ones', () => {
        for (const address of [P2PKH, P2SH, P2WPKH, P2WSH, P2TR, P2WPKH_CAPITALS]) {
            expect(isBitcoinOnchainAddress(address)).toBe(true);
        }
    });

    it('ignores surrounding whitespace, which a paste often carries', () => {
        expect(isBitcoinOnchainAddress(`  ${P2SH}\n`)).toBe(true);
    });

    it('rejects an address whose checksum does not hold', () => {
        expect(isBitcoinOnchainAddress(P2PKH.slice(0, -1) + '3')).toBe(false);
        expect(isBitcoinOnchainAddress(P2WPKH.slice(0, -1) + 'x')).toBe(false);
        // What lower-casing does to a base58 address.
        expect(isBitcoinOnchainAddress(P2SH.toLowerCase())).toBe(false);
    });

    it('rejects other networks', () => {
        expect(isBitcoinOnchainAddress('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(false);
        expect(isBitcoinOnchainAddress('2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc')).toBe(false);
    });

    it('does not take a look-alike for a Bitcoin address', () => {
        for (const other of [
            '3abc@coinos.io', // a username can begin with 3
            '1satoshi@strike.me',
            'lnbc10u1pexampleinvoice',
            'lq1qqexampleliquidaddress',
            'VJLexampleLiquidConfidentialAddress',
            'bc1',
            '123',
            '',
        ]) {
            expect(isBitcoinOnchainAddress(other)).toBe(false);
        }
    });

    it('is false for anything that is not a string', () => {
        expect(isBitcoinOnchainAddress(undefined)).toBe(false);
        expect(isBitcoinOnchainAddress(null)).toBe(false);
        expect(isBitcoinOnchainAddress(42)).toBe(false);
    });
});

describe('normalizeSendDestination', () => {
    it('keeps the case of a base58 Bitcoin address', () => {
        expect(normalizeSendDestination(P2PKH)).toBe(P2PKH);
        expect(normalizeSendDestination(`  ${P2SH} `)).toBe(P2SH);
    });

    it('lower-cases a bech32 address written in capitals, as a QR code often has it', () => {
        expect(normalizeSendDestination(P2WPKH_CAPITALS)).toBe(P2WPKH_CAPITALS.toLowerCase());
        expect(normalizeSendDestination(P2WPKH)).toBe(P2WPKH);
    });

    it('keeps the case of a Liquid base58 address, which is case-sensitive too', () => {
        // Built here rather than copied from somewhere: Liquid's version bytes over a filler payload.
        const confidential = b58.encode(Buffer.concat([Buffer.from([12, 39]), Buffer.alloc(33, 2), Buffer.alloc(20, 7)]));
        const unconfidential = b58.encode(Buffer.concat([Buffer.from([39]), Buffer.alloc(20, 7)]));
        expect(confidential.startsWith('VJL')).toBe(true);
        expect(unconfidential.startsWith('G')).toBe(true);
        expect(normalizeSendDestination(confidential)).toBe(confidential);
        expect(normalizeSendDestination(` ${unconfidential} `)).toBe(unconfidential);
        // and neither is taken for a Bitcoin address
        expect(isBitcoinOnchainAddress(confidential)).toBe(false);
        expect(isBitcoinOnchainAddress(unconfidential)).toBe(false);
    });

    it('lower-cases a Liquid bech32 address written in capitals', () => {
        expect(normalizeSendDestination('LQ1QQEXAMPLELIQUIDADDRESS')).toBe('lq1qqexampleliquidaddress');
    });

    it('still lower-cases Lightning requests and usernames', () => {
        expect(normalizeSendDestination('LNBC10U1PEXAMPLEINVOICE')).toBe('lnbc10u1pexampleinvoice');
        expect(normalizeSendDestination('Satoshi@CoinOS.io')).toBe('satoshi@coinos.io');
    });

    it('returns an empty string for anything that is not a string', () => {
        expect(normalizeSendDestination(undefined)).toBe('');
        expect(normalizeSendDestination(null)).toBe('');
    });
});

describe('the screens that send from a Lightning account', () => {
    const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');

    it('no longer decide "is this Bitcoin" from the bc prefix', () => {
        for (const file of ['src/screens/Send/index.tsx', 'src/screens/ReviewPayment/index.tsx']) {
            expect(read(file)).not.toMatch(/\.startsWith\(['"]bc['"]\)/);
        }
    });

    it('do not lower-case a scanned destination on the way from Home to Send', () => {
        expect(read('src/screens/HomeScreen/index.tsx')).toMatch(
            /dispatchNavigate\('SendScreen', \{ currency, matchedRate, destination: normalizeSendDestination\(sendAddress\) \}\)/,
        );
    });
});
