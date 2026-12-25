/**
 * What the progress screen says about a sale of bitcoin from the Bark Vault.
 *
 * What this protects:
 *   - A sale record is told in bitcoin-in, USDT-out terms, never as a USDT
 *     deposit, and its steps name the Bark Vault and USDT.
 *   - A stall while an on-chain deposit is still confirming is told as slow,
 *     not as a problem: bitcoin confirmations outlast thresholds tuned for
 *     Tron, and a false alarm teaches users to ignore the real one.
 *   - A sale that ended says what became of the bitcoin, and a settled one
 *     says how much USDT arrived, preferring Flashnet's figure.
 *   - The history store writes a settled sale as USDT arriving on Tron, and
 *     the history merge drops the bare "received" row the sale explains.
 */

import { buildUsdtHistory } from '../../src/services/tron/history';
import { ONCHAIN_BTC_DEPOSIT, USDT_TRON_SETTLE } from '../../src/services/tron/sellConversion';
import { describeUsdtSwap, isSaleRecord, saleUsdt } from '../../src/services/tron/swapMessages';
import type { UsdtSwapRecord } from '../../src/services/tron/swapRun';

const T0 = 1797000000000;
const TRON_ADDRESS = 'TNrDPeCdW8CFQqkM6uJxT381MhJyusgaJq';

function sale(over: Partial<UsdtSwapRecord> = {}, order: Partial<UsdtSwapRecord['order']> = {}): UsdtSwapRecord {
    return {
        id: 'q_sale_0001',
        phase: 'following',
        startedAtMs: T0,
        updatedAtMs: T0,
        request: { usdtAmount: '7.87', destination: TRON_ADDRESS },
        quote: { depositAmount: '0.0002', settleAmount: '7.87', settleAmountIsFirm: false, minSettleAmount: null },
        order: {
            id: 'q_sale_0001',
            status: 'awaiting_deposit',
            depositAddress: 'bc1qdeposit0000000000000000000000000000000',
            depositAsset: ONCHAIN_BTC_DEPOSIT,
            settleAsset: USDT_TRON_SETTLE,
            depositAmount: '0.0002',
            settleAmount: null,
            settleAddress: TRON_ADDRESS,
            refundAddress: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
            createdAtMs: T0,
            expiresAtMs: T0 + 120_000,
            statusChangedAtMs: T0,
            depositTxId: 'ark-txid-1',
            ...order,
        },
        transfers: [],
        stall: 'none',
        sale: { source: 'ark', rail: 'onchain', depositSats: 20000, amountBtc: '0.0002', feeSats: 350, sendId: 'ark-txid-1' },
        ...over,
    };
}

describe('describeUsdtSwap for a sale', () => {
    it('tells a sale apart from a deposit', () => {
        expect(isSaleRecord(sale())).toBe(true);
        const deposit = { ...sale() } as UsdtSwapRecord & { sale?: unknown };
        delete deposit.sale;
        expect(isSaleRecord(deposit)).toBe(false);
    });

    it('describes the payment from the Bark Vault in sats', () => {
        const view = describeUsdtSwap(sale({ phase: 'sending' }));
        expect(view.title).toBe('Paying from your Bark Vault');
        expect(view.detail).toContain('20,000 sats');
        expect(view.steps!.map(s => s.label)).toEqual([
            'Bitcoin sent from Bark Vault',
            'Received by Flashnet',
            'Swapped to USDT',
            'USDT delivered',
        ]);
        expect(view.steps![0].state).toBe('active');
        expect(view.busy).toBe(true);
    });

    it('names a Strike account instead of the vault when Strike paid', () => {
        const strike = sale({ phase: 'sending', sale: { ...sale().sale!, source: 'strike', rail: 'lightning', feeSats: null } });
        const view = describeUsdtSwap(strike);
        expect(view.title).toBe('Paying from your Strike account');
        expect(view.detail).toMatch(/Strike account/);
        expect(view.steps![0].label).toBe('Bitcoin sent from Strike account');
        const refunded = describeUsdtSwap(sale({ phase: 'finished', sale: strike.sale }, { status: 'refunded' }));
        expect(refunded.detail).toMatch(/returned the bitcoin to your Strike account/);
        expect(refunded.detail).not.toMatch(/Bark/);
    });

    it('names a CoinOS account when CoinOS paid, in every step and in every ending', () => {
        const coinos = sale({ phase: 'sending', sale: { ...sale().sale!, source: 'coinos', rail: 'lightning', feeSats: null } });
        const view = describeUsdtSwap(coinos);
        expect(view.title).toBe('Paying from your CoinOS account');
        expect(view.detail).toMatch(/CoinOS account is paying 20,000 sats/);
        expect(view.steps![0].label).toBe('Bitcoin sent from CoinOS account');
        const refunded = describeUsdtSwap(sale({ phase: 'finished', sale: coinos.sale }, { status: 'refunded' }));
        expect(refunded.detail).toMatch(/returned the bitcoin to your CoinOS account/);
        expect(refunded.detail).not.toMatch(/Bark|Strike/);
        const notSent = describeUsdtSwap(
            sale({ phase: 'not_sent', sale: coinos.sale, sendError: { code: 'COINOS_SEND_FAILED', message: 'CoinOS refused.', remedy: 'retry' } }),
        );
        expect(notSent.title).toBe('Nothing was sent');
        expect(notSent.detail).toContain('CoinOS refused.');
    });

    it('names the Hot or Cold Vault when one of them paid, in every step', () => {
        const hot = describeUsdtSwap(sale({ sale: { source: 'hot', rail: 'onchain', depositSats: 23000, amountBtc: '0.00023', feeSats: 612, sendId: 'f'.repeat(64) } }));
        expect(hot.steps?.[0].label).toBe('Bitcoin sent from Hot Vault');
        expect(hot.title).toBe('Bitcoin sent, waiting for confirmation');
        const cold = describeUsdtSwap(sale({ sale: { source: 'cold', rail: 'onchain', depositSats: 23000, amountBtc: '0.00023', feeSats: null, sendId: 'f'.repeat(64) } }, { status: 'refunding' }));
        expect(cold.detail).toContain('Cold Vault');
    });

    it('waits for Flashnet in on-chain terms, and in Lightning terms over Lightning', () => {
        expect(describeUsdtSwap(sale()).detail).toMatch(/bitcoin network/);
        const lightning = sale({ sale: { ...sale().sale!, rail: 'lightning' } });
        expect(describeUsdtSwap(lightning).detail).toMatch(/Lightning/);
    });

    it('says the USDT can take minutes after a Lightning payment, and that leaving is safe', () => {
        // Measured on mainnet 2026-12-11: the Lightning payment settled in
        // about 5 seconds, the Tron payout came several minutes later.
        const lightning = sale({ sale: { ...sale().sale!, rail: 'lightning' } });
        expect(describeUsdtSwap(lightning).detail).toMatch(/few minutes/);
        expect(describeUsdtSwap(lightning).detail).toMatch(/safe to leave/);
        for (const status of ['processing', 'settling'] as const) {
            expect(describeUsdtSwap(sale({ sale: lightning.sale }, { status })).detail).toMatch(/few minutes/);
        }
        const slow = describeUsdtSwap(sale({ stall: 'slow', sale: { ...sale().sale!, rail: 'lightning' } }, { status: 'processing' }));
        expect(slow.notice).toMatch(/minutes/);
        expect(slow.notice).toMatch(/safe to leave/);
    });

    it('tells a stall during on-chain confirmation as slow, not as a problem', () => {
        const stalled = describeUsdtSwap(sale({ stall: 'stalled' }, { status: 'confirming' }));
        expect(stalled.tone).toBe('working');
        expect(stalled.showSupport).toBe(false);
        expect(stalled.notice).toMatch(/hour or more/);
    });

    it('tells a stall after confirmation as a problem with support', () => {
        const stalled = describeUsdtSwap(sale({ stall: 'stalled' }, { status: 'processing' }));
        expect(stalled.tone).toBe('problem');
        expect(stalled.showSupport).toBe(true);
        expect(stalled.title).toBe('Swapping to USDT');
    });

    it('tells a Lightning stall as a problem at once, since there is nothing to confirm', () => {
        const lightning = sale({ stall: 'stalled', sale: { ...sale().sale!, rail: 'lightning' } });
        expect(describeUsdtSwap(lightning).tone).toBe('problem');
    });

    it('celebrates a settled sale with the USDT that arrived, preferring Flashnet’s figure', () => {
        const done = describeUsdtSwap(sale({ phase: 'finished' }, { status: 'settled', settleAmount: '7.81' }));
        expect(done.tone).toBe('success');
        expect(done.detail).toContain('7.81 USDT');
        expect(done.steps!.every(s => s.state === 'done')).toBe(true);
        expect(saleUsdt(sale())).toBe('7.87');
    });

    it('says what became of the bitcoin when a sale did not settle', () => {
        expect(describeUsdtSwap(sale({ phase: 'finished' }, { status: 'refunded' })).title).toBe('Bitcoin returned');
        const expired = describeUsdtSwap(sale({ phase: 'finished' }, { status: 'expired' }));
        expect(expired.detail).toMatch(/Bark Vault/);
        expect(expired.showSupport).toBe(true);
        expect(describeUsdtSwap(sale({ phase: 'finished' }, { status: 'failed' })).title).toBe('Swap failed');
    });

    it('shows the recorded reason when nothing was sent or the outcome is unknown', () => {
        const notSent = describeUsdtSwap(sale({ phase: 'not_sent', sendError: { code: 'ARK_SEND_FAILED', message: 'Refused.', remedy: 'retry' } }));
        expect(notSent.title).toBe('Nothing was sent');
        expect(notSent.detail).toBe('Refused.');
        expect(notSent.showSupport).toBe(false);
        const unknown = describeUsdtSwap(sale({ phase: 'unconfirmed', sendError: { code: 'ARK_SEND_UNKNOWN', message: 'Maybe.', remedy: 'check_status' } }));
        expect(unknown.title).toBe('Payment not confirmed yet');
        expect(unknown.detail).toBe('Maybe.');
    });
});

describe('a sale in history', () => {
    it('lists the sale under way as pending from the moment the vault paid', () => {
        for (const phase of ['following', 'checking', 'unconfirmed'] as const) {
            const [e] = buildUsdtHistory(TRON_ADDRESS, [], [], sale({ phase }));
            expect(e.kind === 'swap' && e.status).toBe('pending');
            expect(e.kind === 'swap' && e.amount).toBe('7.87');
            expect(e.kind === 'swap' && e.sale?.btcAmount).toBe('0.0002');
            expect(e.id).toBe('swap:q_sale_0001');
        }
    });

    it('does not list a sale that has not paid, or one that ended, as pending', () => {
        for (const phase of ['sending', 'not_sent', 'finished'] as const) {
            expect(buildUsdtHistory(TRON_ADDRESS, [], [], sale({ phase }))).toEqual([]);
        }
        expect(buildUsdtHistory(TRON_ADDRESS, [], [], null)).toEqual([]);
    });

    it('lets the receipt win once the log has the same sale', () => {
        const log = {
            id: 'q_sale_0001',
            atMs: T0 + 61_000,
            usdtAmount: '7.81',
            settleAmount: '7.81',
            settleNetwork: 'tron' as const,
            settleAddress: TRON_ADDRESS,
            status: 'settled' as const,
            sale: { source: 'ark' as const, btcAmount: '0.0002' },
        };
        const entries = buildUsdtHistory(TRON_ADDRESS, [], [log], sale({ phase: 'following' }));
        expect(entries).toHaveLength(1);
        expect(entries[0].kind === 'swap' && entries[0].status).toBe('settled');
    });

    it('drops the received transfer that a settled sale delivered', () => {
        const transfers = [
            { txID: 'tron-tx-hash', from: 'TFlashnet000000000000000000000000000', to: TRON_ADDRESS, valueUnits: '7810000', atMs: T0 + 60_000 },
            { txID: 'other', from: 'TSomeone0000000000000000000000000000', to: TRON_ADDRESS, valueUnits: '1000000', atMs: T0 + 70_000 },
        ] as any[];
        const swaps = [
            {
                id: 'q_sale_0001',
                atMs: T0 + 61_000,
                usdtAmount: '7.81',
                settleAmount: '7.81',
                settleNetwork: 'tron' as const,
                settleAddress: TRON_ADDRESS,
                status: 'settled' as const,
                sale: { source: 'ark' as const, btcAmount: '0.0002', settleTxId: 'tron-tx-hash' },
            },
        ];
        const entries = buildUsdtHistory(TRON_ADDRESS, transfers, swaps);
        expect(entries.map(e => e.id)).toEqual(['in:other', 'swap:q_sale_0001']);
        const swap = entries.find(e => e.kind === 'swap')!;
        expect(swap.kind === 'swap' && swap.sale?.btcAmount).toBe('0.0002');
    });
});
