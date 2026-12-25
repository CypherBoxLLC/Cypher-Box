/**
 * What the USDT card says and does about the stored swap.
 *
 * What this protects:
 *   - A swap under way is named on the card, so a user who left the progress
 *     screen can see it is still moving and get back to it.
 *   - The Swap button reopens a swap that still needs watching, and only
 *     that: a settled swap is cleared so the button starts the one typed.
 *   - No em dash reaches the copy.
 */

import { asset } from '../../src/services/chainSwap/types';
import type { UsdtSwapRecord } from '../../src/services/tron/swapRun';
import { isSwapUnderWay, swapButtonAction, swapNote } from '../../src/components/UsdtWallet/swapNote';

const EM_DASH = '\u2014';

const record = (over: Partial<UsdtSwapRecord> = {}): UsdtSwapRecord => ({
    id: 'q_1',
    phase: 'following',
    startedAtMs: 0,
    updatedAtMs: 0,
    request: { usdtAmount: '15', destination: 'bc1qexample', payout: 'hot' },
    quote: { depositAmount: '15', settleAmount: '0.00025', settleAmountIsFirm: false, minSettleAmount: null },
    order: {
        id: 'ord_1',
        status: 'awaiting_deposit',
        depositAddress: 'TKHuVq1oKVruCGLvqVexFs6dawKv6fQgFs',
        depositAsset: asset('usdt', 'tron'),
        settleAsset: asset('btc', 'bitcoin'),
        depositAmount: '15',
        settleAmount: null,
        settleAddress: 'bc1qexample',
        refundAddress: 'TNrDPeCdW8CFQqkM6uJxT381MhJyusgaJq',
        depositTxId: 'tx_a',
        createdAtMs: 0,
        expiresAtMs: 0,
        statusChangedAtMs: 0,
    },
    transfers: [{ txID: 'tx_a', expirationMs: 0 }],
    stall: 'none',
    ...over,
});

const sale = (over: Partial<UsdtSwapRecord> = {}): UsdtSwapRecord =>
    record({
        request: { usdtAmount: '8.1', destination: 'lnbc1example' },
        sale: { source: 'ark', rail: 'lightning', depositSats: 20000, amountBtc: '0.0002', feeSats: 0, sendId: null },
        ...over,
    });

describe('isSwapUnderWay', () => {
    it('is true from sending through following, and false once ended or absent', () => {
        for (const phase of ['sending', 'checking', 'unconfirmed', 'following'] as const) {
            expect(isSwapUnderWay(record({ phase }))).toBe(true);
        }
        expect(isSwapUnderWay(record({ phase: 'finished' }))).toBe(false);
        expect(isSwapUnderWay(record({ phase: 'not_sent' }))).toBe(false);
        expect(isSwapUnderWay(null)).toBe(false);
    });
});

describe('swapButtonAction', () => {
    it('starts a new swap when none is stored', () => {
        expect(swapButtonAction(null)).toBe('start');
    });

    it('reopens a swap that is under way or was not sent', () => {
        expect(swapButtonAction(record({ phase: 'following' }))).toBe('reopen');
        expect(swapButtonAction(record({ phase: 'unconfirmed' }))).toBe('reopen');
        expect(swapButtonAction(record({ phase: 'not_sent' }))).toBe('reopen');
    });

    it('clears a settled swap so the typed one can start', () => {
        expect(swapButtonAction(record({ phase: 'finished' }))).toBe('clear');
    });
});

describe('swapNote', () => {
    it('names a buy under way and says a tap follows it', () => {
        const note = swapNote(record({ phase: 'following' }));
        expect(note).toEqual({ text: 'Swapping 15 USDT to bitcoin. Tap to follow.', warning: false });
    });

    it('names a sale under way with the bitcoin leaving and the USDT expected', () => {
        const note = swapNote(sale({ phase: 'following' }));
        expect(note?.text).toBe('Selling 0.0002 BTC for ~8.10 USDT. Tap to follow.');
        expect(note?.warning).toBe(false);
    });

    it('warns about a swap that was not sent', () => {
        const note = swapNote(record({ phase: 'not_sent' }));
        expect(note?.warning).toBe(true);
        expect(note?.text).toContain('not sent');
    });

    it('says nothing once the swap has settled, or when none is stored', () => {
        expect(swapNote(record({ phase: 'finished' }))).toBeNull();
        expect(swapNote(null)).toBeNull();
    });

    it('keeps em dashes out of the copy', () => {
        for (const phase of ['sending', 'following', 'not_sent'] as const) {
            expect(swapNote(record({ phase }))?.text ?? '').not.toContain(EM_DASH);
            expect(swapNote(sale({ phase }))?.text ?? '').not.toContain(EM_DASH);
        }
    });
});
