/**
 * A sale of bitcoin paid by the Hot or Cold Vault's own send.
 *
 * What this protects:
 *   - The review books the priced sale, and only a broadcast to that sale's
 *     deposit address is taken as paying it: an ordinary send to any other
 *     address stays an ordinary send.
 *   - The hand-over writes the swap down at "following", with the transaction
 *     as the deposit id and the vault as the source, so the progress screen,
 *     the card and history show it as they show a Bark Vault sale.
 *   - A booking is used once, and a sale the runner cannot take, because
 *     another swap is under way, falls back to the plain broadcast screen
 *     rather than throwing after the coins are out.
 *   - The strings the vault sale shows exist in both languages, with the same
 *     placeholders, English numerals and no em dash.
 */

import fs from 'fs';
import path from 'path';

import type { UsdtSwapRunner, UsdtVaultSaleStart } from '../../src/services/tron/swapRun';
import { ONCHAIN_BTC_DEPOSIT, type PreparedBitcoinSale, USDT_TRON_SETTLE } from '../../src/services/tron/sellConversion';
import { bookVaultSale, bookedVaultSale, forgetVaultSale, recordVaultSaleBroadcast } from '../../src/services/tron/vaultSale';

const T0 = 1797000000000;
const TRON_ADDRESS = 'TNrDPeCdW8CFQqkM6uJxT381MhJyusgaJq';
const DEPOSIT_ADDRESS = 'bc1qdeposit0000000000000000000000000000000';
const HOT_REFUND = 'bc1qhotvault00000000000000000000000000000';

const prepared: PreparedBitcoinSale = {
    quote: {
        id: 'q_vault_0001',
        depositAsset: ONCHAIN_BTC_DEPOSIT,
        settleAsset: USDT_TRON_SETTLE,
        depositAmount: '0.00023',
        settleAmount: '20.00',
        expiresAt: new Date(T0 + 120_000),
        settleAmountIsFirm: false,
        minSettleAmount: null,
        depositAddress: DEPOSIT_ADDRESS,
        allInCostFraction: null,
    },
    order: {
        id: 'q_vault_0001',
        status: 'awaiting_deposit',
        depositAddress: DEPOSIT_ADDRESS,
        depositAsset: ONCHAIN_BTC_DEPOSIT,
        settleAsset: USDT_TRON_SETTLE,
        depositAmount: '0.00023',
        settleAmount: '20.00',
        settleAddress: TRON_ADDRESS,
        refundAddress: HOT_REFUND,
        createdAt: new Date(T0),
        expiresAt: new Date(T0 + 120_000),
        statusChangedAt: new Date(T0),
    },
    deposit: ONCHAIN_BTC_DEPOSIT,
    depositAddress: DEPOSIT_ADDRESS,
    depositAmount: '0.00023',
    depositSats: 23000,
    settleAmount: '20.00',
    broadcastBy: new Date(T0 + 30_000),
};

const request = { usdtAmount: '20.00', destination: TRON_ADDRESS };

function runner(canStart = true) {
    const started: UsdtVaultSaleStart[] = [];
    const fake: Pick<UsdtSwapRunner, 'canStart' | 'startVaultSale'> = {
        canStart: () => canStart,
        startVaultSale: input => {
            started.push(input);
        },
    };
    return { fake, started };
}

beforeEach(() => {
    forgetVaultSale();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('booking a vault sale', () => {
    it('is found by its deposit address and by nothing else', () => {
        bookVaultSale({ prepared, source: 'hot', request });
        expect(bookedVaultSale(DEPOSIT_ADDRESS)?.source).toBe('hot');
        expect(bookedVaultSale('bc1qsomeoneelse')).toBeNull();
        expect(bookedVaultSale(null)).toBeNull();
        expect(bookedVaultSale(undefined)).toBeNull();
    });

    it('is replaced by the next booking and dropped when forgotten', () => {
        bookVaultSale({ prepared, source: 'hot', request });
        bookVaultSale({ prepared, source: 'cold', request });
        expect(bookedVaultSale(DEPOSIT_ADDRESS)?.source).toBe('cold');
        forgetVaultSale();
        expect(bookedVaultSale(DEPOSIT_ADDRESS)).toBeNull();
    });
});

describe('a vault send that broadcast', () => {
    it('hands a sale to the runner with the transaction and the fee, and uses the booking up', () => {
        bookVaultSale({ prepared, source: 'hot', request });
        const { fake, started } = runner();
        expect(recordVaultSaleBroadcast(fake, { to: DEPOSIT_ADDRESS, txID: 'f'.repeat(64), feeSats: 612 })).toBe(true);
        expect(started).toEqual([{ prepared, source: 'hot', request, txID: 'f'.repeat(64), feeSats: 612 }]);
        // The same broadcast reported twice, or a later send, starts nothing.
        expect(recordVaultSaleBroadcast(fake, { to: DEPOSIT_ADDRESS, txID: 'f'.repeat(64), feeSats: 612 })).toBe(false);
        expect(started).toHaveLength(1);
    });

    it('leaves an ordinary send alone, booking or not', () => {
        const { fake, started } = runner();
        expect(recordVaultSaleBroadcast(fake, { to: 'bc1qcoldvault', txID: 'a'.repeat(64), feeSats: 300 })).toBe(false);
        bookVaultSale({ prepared, source: 'hot', request });
        expect(recordVaultSaleBroadcast(fake, { to: 'bc1qcoldvault', txID: 'a'.repeat(64), feeSats: 300 })).toBe(false);
        expect(recordVaultSaleBroadcast(fake, { to: null, txID: 'a'.repeat(64), feeSats: 300 })).toBe(false);
        expect(started).toHaveLength(0);
        // The booking is still there for the sale's own broadcast.
        expect(bookedVaultSale(DEPOSIT_ADDRESS)).not.toBeNull();
    });

    it('falls back to the plain broadcast screen when another swap is under way, and drops the booking', () => {
        bookVaultSale({ prepared, source: 'cold', request });
        const { fake, started } = runner(false);
        expect(recordVaultSaleBroadcast(fake, { to: DEPOSIT_ADDRESS, txID: 'b'.repeat(64), feeSats: null })).toBe(false);
        expect(started).toHaveLength(0);
        expect(bookedVaultSale(DEPOSIT_ADDRESS)).toBeNull();
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('q_vault_0001'));
    });
});

describe('the strings a vault sale shows', () => {
    const read = (name: string) =>
        JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'loc', name), 'utf8')).cypherbox.usdt_sale as Record<string, string>;
    const en = read('en.json');
    const ar = read('ar.json');
    const placeholders = (text: string) => (text.match(/\{[a-z_]+\}/g) ?? []).sort();

    it.each(['awaiting_onchain_title', 'awaiting_onchain_detail', 'wallet_hot', 'wallet_cold', 'step_sent'])(
        '%s exists in both languages with the same placeholders, English numerals and no em dash',
        key => {
            expect(typeof en[key]).toBe('string');
            expect(typeof ar[key]).toBe('string');
            expect(placeholders(ar[key])).toEqual(placeholders(en[key]));
            expect(ar[key]).not.toMatch(/[\u0660-\u0669]/);
            expect(en[key] + ar[key]).not.toMatch(/\u2014/);
        },
    );
});
