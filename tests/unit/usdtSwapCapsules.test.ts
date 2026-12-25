/**
 * The capsule picker inside the USDT sale: which capsules pay the deposit.
 *
 * What this protects:
 *   - The running total is the ticked capsules and nothing else, and "still
 *     missing" is the deposit less that total, never negative.
 *   - Next is live only once the ticked capsules cover the deposit, and never
 *     with nothing ticked, whatever the deposit.
 *   - A vault that cannot cover the deposit is told so before anything is
 *     ticked.
 *   - What goes on to the vault send is in the vault's order and the shape
 *     that screen already reads.
 *   - The English and Arabic strings carry the same placeholders, use English
 *     numerals and have no em dash.
 */

import fs from 'fs';
import path from 'path';

import { capsulesDataFor, missingSats, sortForPicker, summarizeCoverage, toggleId } from '../../src/screens/UsdtSwapCapsules/coverage';

const utxo = [
    { txid: 'b'.repeat(64), vout: 0, value: 60_000, address: 'bc1qb', height: 820_002 },
    { txid: 'a'.repeat(64), vout: 1, value: 25_000, address: 'bc1qa1', height: 820_001 },
    { txid: 'a'.repeat(64), vout: 0, value: 15_000, address: 'bc1qa0', height: 820_001 },
];
const id = (u: { txid: string; vout: number }) => `${u.txid}:${u.vout}`;

describe('missingSats', () => {
    it('is the deposit less what is ticked, and never negative', () => {
        expect(missingSats(0, 50_000)).toBe(50_000);
        expect(missingSats(20_000, 50_000)).toBe(30_000);
        expect(missingSats(50_000, 50_000)).toBe(0);
        expect(missingSats(80_000, 50_000)).toBe(0);
    });

    it('rounds against the user: a fractional deposit is rounded up, a fractional total down', () => {
        expect(missingSats(49_999.6, 50_000)).toBe(1);
        expect(missingSats(50_000, 49_999.2)).toBe(0);
        expect(missingSats(49_999, 49_999.2)).toBe(1);
    });

    it('treats garbage as nothing', () => {
        expect(missingSats(NaN, 10)).toBe(10);
        expect(missingSats(10, NaN)).toBe(0);
        expect(missingSats(-5, 10)).toBe(10);
    });
});

describe('summarizeCoverage', () => {
    it('adds up the ticked capsules only', () => {
        const c = summarizeCoverage(utxo, [id(utxo[1]), id(utxo[2])], 50_000);
        expect(c.tickedSats).toBe(40_000);
        expect(c.tickedCount).toBe(2);
        expect(c.missingSats).toBe(10_000);
        expect(c.covered).toBe(false);
        expect(c.canContinue).toBe(false);
    });

    it('enables Next once the deposit is covered', () => {
        const c = summarizeCoverage(utxo, [id(utxo[0])], 50_000);
        expect(c.missingSats).toBe(0);
        expect(c.covered).toBe(true);
        expect(c.canContinue).toBe(true);
    });

    it('never enables Next with nothing ticked, even for a zero deposit', () => {
        const c = summarizeCoverage(utxo, [], 0);
        expect(c.covered).toBe(true);
        expect(c.canContinue).toBe(false);
        expect(summarizeCoverage(utxo, [], 50_000).missingSats).toBe(50_000);
    });

    it('ignores ids that match no capsule, so a coin spent since the list loaded cannot count', () => {
        const c = summarizeCoverage(utxo, ['c'.repeat(64) + ':0', id(utxo[0])], 50_000);
        expect(c.tickedSats).toBe(60_000);
        expect(c.tickedCount).toBe(1);
    });

    it('knows whether the vault could ever cover the deposit', () => {
        expect(summarizeCoverage(utxo, [], 100_000).vaultCanCover).toBe(true);
        expect(summarizeCoverage(utxo, [], 100_000).vaultSats).toBe(100_000);
        expect(summarizeCoverage(utxo, [], 100_001).vaultCanCover).toBe(false);
        expect(summarizeCoverage([], [], 1).vaultCanCover).toBe(false);
        expect(summarizeCoverage(null, null, 1).tickedSats).toBe(0);
    });
});

describe('capsulesDataFor', () => {
    it('lists the ticked capsules in the vault order with id, value and address', () => {
        expect(capsulesDataFor(utxo, [id(utxo[2]), id(utxo[0])])).toEqual([
            { id: id(utxo[0]), value: 60_000, address: 'bc1qb' },
            { id: id(utxo[2]), value: 15_000, address: 'bc1qa0' },
        ]);
    });

    it('falls back to amount when a capsule has no value field', () => {
        const u = [{ txid: 'd'.repeat(64), vout: 0, value: 0, amount: 700, address: 'bc1qd' }];
        expect(capsulesDataFor(u, [id(u[0])])).toEqual([{ id: id(u[0]), value: 700, address: 'bc1qd' }]);
    });
});

describe('toggleId and sortForPicker', () => {
    it('ticks and unticks without touching the others', () => {
        expect(toggleId([], 'x')).toEqual(['x']);
        expect(toggleId(['x', 'y'], 'x')).toEqual(['y']);
        expect(toggleId(['y'], 'x')).toEqual(['y', 'x']);
    });

    it('orders oldest first, then by outpoint, without mutating the input', () => {
        const sorted = sortForPicker(utxo);
        expect(sorted.map(id)).toEqual([id(utxo[2]), id(utxo[1]), id(utxo[0])]);
        expect(utxo[0].value).toBe(60_000);
    });
});

describe('the strings', () => {
    const root = path.resolve(__dirname, '..', '..');
    const read = (lang: string) => JSON.parse(fs.readFileSync(path.join(root, 'loc', `${lang}.json`), 'utf8'));
    const en = read('en');
    const ar = read('ar');
    const placeholders = (s: string) => (s.match(/\{[a-z_]+\}/g) || []).sort();

    it('exist in both languages with the same placeholders', () => {
        const e = en.cypherbox.usdt_swap.capsules;
        const a = ar.cypherbox.usdt_swap.capsules;
        expect(Object.keys(a).sort()).toEqual(Object.keys(e).sort());
        for (const k of Object.keys(e)) {
            expect(placeholders(a[k])).toEqual(placeholders(e[k]));
        }
        for (const k of ['sell_usdt_title', 'sell_usdt_amount']) {
            expect(typeof en.cypherbox.vault.cold_storage[k]).toBe('string');
            expect(typeof ar.cypherbox.vault.cold_storage[k]).toBe('string');
        }
        expect(typeof en.cypherbox.payments.common.swap_deposit_address_label).toBe('string');
        expect(typeof ar.cypherbox.payments.common.swap_deposit_address_label).toBe('string');
    });

    it('use English numerals and no em dash', () => {
        const all = [
            ...Object.values(en.cypherbox.usdt_swap.capsules),
            ...Object.values(ar.cypherbox.usdt_swap.capsules),
            en.cypherbox.vault.cold_storage.sell_usdt_title,
            ar.cypherbox.vault.cold_storage.sell_usdt_title,
            en.cypherbox.vault.cold_storage.sell_usdt_amount,
            ar.cypherbox.vault.cold_storage.sell_usdt_amount,
        ] as string[];
        for (const s of all) {
            expect(s).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/);
            expect(s).not.toMatch(/\u2014/);
        }
    });
});
