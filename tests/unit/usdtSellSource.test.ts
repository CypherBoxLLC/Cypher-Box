/**
 * Selling bitcoin for USDT from the Bark Vault: which rail, which wallets
 * qualify, what the route allows, and how the vault pays.
 *
 * What this protects:
 *   - The Bark Vault uses Lightning only when Flashnet offers the route AND
 *     there is a Lightning refund target of the user's. Flashnet refuses a
 *     bitcoin address as the refund target on that route (read 2026-12-11),
 *     so without one the vault deposits on chain, where its own address is
 *     the refund address.
 *   - The quote is booked with the asset the rail needs, and a Lightning quote
 *     is refused unless its invoice asks for exactly the quoted sats.
 *   - Only wallets holding MORE than the amount qualify: every source pays
 *     its fee on top.
 *   - The amount is judged against the route's own bounds, in bitcoin.
 *   - The Ark send is asked for exactly the quoted sats, to exactly the quoted
 *     destination, through the kind the rail implies, and a Lightning deposit
 *     is not paid once its quote has expired.
 *
 * The Ark send module is mocked at its boundary: nothing here opens a wallet.
 */

import * as flashnetAPIs from '../../src/api/flashnetAPIs';
import { AmountOutOfRangeError, ChainSwapError, type ChainSwapQuote } from '../../src/services/chainSwap';
import {
    LIGHTNING_BTC_DEPOSIT,
    ONCHAIN_BTC_DEPOSIT,
    type PreparedBitcoinSale,
    invoiceSats,
    prepareBitcoinSale,
    satsOfBitcoin,
} from '../../src/services/tron/sellConversion';
import {
    arkDestinationForSale,
    isLightningRefundTarget,
    knownLightningRefundTarget,
    lightningRefundPrefill,
    normalizeLightningRefundTarget,
    assertSaleAmount,
    checkSaleAmount,
    chooseArkDepositRail,
    classifyArkFeeFailure,
    estimateLightningSaleReserve,
    estimateStrikeSaleReserve,
    isBitcoinSaleSource,
    isLightningSaleSource,
    isSalePaymentPending,
    lightningInvoiceForSale,
    payBitcoinSaleFromLightningAccount,
    payBitcoinSaleFromStrike,
    strikeInvoiceForSale,
    depositAssetForSale,
    eligibleSaleSources,
    estimateArkSaleFee,
    payBitcoinSaleFromArk,
    railOfSale,
} from '../../src/services/tron/sellSource';
import { strikeBitcoinSats } from '../../src/screens/UsdtSwapConfirm/strikeBalance';

jest.mock('../../src/api/flashnetAPIs', () => {
    const actual = jest.requireActual('../../src/api/flashnetAPIs');
    return { ...actual, requestFlashnetQuote: jest.fn() };
});

// The Ark send module stands in for the SDK boundary: the same two kinds its
// classifier returns for the destinations a sale can be given, and no wallet.
jest.mock('../../src/services/ark/send', () => ({
    __esModule: true,
    classifyArkDestination: (raw: string) => {
        const value = raw.trim();
        if (/^lnbc/i.test(value)) return { kind: 'ln-invoice', value };
        if (/^(bc1|tb1)[a-z0-9]{13,89}$/i.test(value)) return { kind: 'onchain', value };
        return { kind: 'unknown', value };
    },
    estimateArkSendFee: jest.fn(),
    executeArkSend: jest.fn(),
}));

const requestQuote = flashnetAPIs.requestFlashnetQuote as jest.MockedFunction<typeof flashnetAPIs.requestFlashnetQuote>;

const TRON_ADDRESS = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ARK_ONCHAIN_REFUND = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const DEPOSIT_ADDRESS = 'bc1qdeposit0000000000000000000000000000000';
/** A Flashnet deposit invoice for 20,000 sats (lnbc200u), from a probe quote. Long expired. */
const INVOICE_20000 =
    'lnbc200u1p43kncgpp5tf695juwetse4f5qvqnuzkwqeazqsh8k7afsxuhkqrnu72awts9ssp5sc0gkq889zcvh4049wj843zjpxh6flmd2czxffxvtcepyv5ucfnsxqyz5z5np4qvyndeaqzman7h898jxm98dzkm0mlrsx36s93smrur7h0azyyuxc5rzjq25carzepgd4vqsyn44jrk85ezrpju92xyrk9apw4cdjh6yrwt5jgqqqqrt49lmtcqqqqqqqqqqq86qq9qcqzpudz8daexgwnsv9e97vp3vycxzet9xvknxepevyknwerx8yknsv3hxqknvetzxgmrycf389nxvvg9qyyssqnzz443ujdg6acymjhccn04tduq4snnutx5culjq32kepq8ct3v5jryqtdtjfu0uxmvh2mclg5xhaksempjd8ktfj4ejn666xpexvq0qpx9tg8c';
const EXPIRES_AT = new Date('2026-12-11T12:00:00Z');

const quote = (over: Partial<ChainSwapQuote> = {}): ChainSwapQuote =>
    ({
        id: 'q1',
        depositAsset: { coin: 'btc', network: 'bitcoin' },
        settleAsset: { coin: 'usdt', network: 'tron' },
        depositAmount: '0.0002',
        settleAmount: '7.87',
        expiresAt: EXPIRES_AT,
        depositAddress: DEPOSIT_ADDRESS,
        ...over,
    }) as ChainSwapQuote;

const lightningQuote = () => quote({ depositAsset: LIGHTNING_BTC_DEPOSIT, depositAddress: INVOICE_20000 });

const prepared = (over: Partial<PreparedBitcoinSale> = {}): PreparedBitcoinSale =>
    ({
        quote: quote(),
        order: {} as PreparedBitcoinSale['order'],
        deposit: ONCHAIN_BTC_DEPOSIT,
        depositAddress: DEPOSIT_ADDRESS,
        depositAmount: '0.0002',
        depositSats: 20000,
        settleAmount: '7.87',
        broadcastBy: new Date(EXPIRES_AT.getTime() - 90_000),
        ...over,
    }) as PreparedBitcoinSale;

beforeEach(() => {
    requestQuote.mockReset();
});

describe('chooseArkDepositRail', () => {
    it('uses Lightning only when it is offered and a refund target exists', () => {
        expect(chooseArkDepositRail({ lightningOffered: true, lightningRefundTarget: 'user@example.com' })).toBe('lightning');
    });
    it('falls back to on chain without a refund target, since Flashnet refuses a bitcoin one on that route', () => {
        expect(chooseArkDepositRail({ lightningOffered: true })).toBe('onchain');
        expect(chooseArkDepositRail({ lightningOffered: true, lightningRefundTarget: '  ' })).toBe('onchain');
        expect(chooseArkDepositRail({ lightningOffered: true, lightningRefundTarget: null })).toBe('onchain');
    });
    it('falls back to on chain when the route is not offered', () => {
        expect(chooseArkDepositRail({ lightningOffered: false, lightningRefundTarget: 'user@example.com' })).toBe('onchain');
    });
    it('does not count a target that is not a Lightning address, so an LNURL or an invoice stays on chain', () => {
        expect(chooseArkDepositRail({ lightningOffered: true, lightningRefundTarget: 'LNURL1DP68GURN8GHJ7MRWW4EXCTNXD9SHG6NPVCHXXMMD9AKXUATJDSKHQCTE' })).toBe('onchain');
        expect(chooseArkDepositRail({ lightningOffered: true, lightningRefundTarget: INVOICE_20000 })).toBe('onchain');
    });
});

describe('isLightningRefundTarget', () => {
    it('accepts a Lightning address of 10 to 200 characters in the characters the proxy passes', () => {
        expect(isLightningRefundTarget('name@wallet.com')).toBe(true);
        expect(isLightningRefundTarget('  Name@Strike.me ')).toBe(true);
        expect(isLightningRefundTarget('a.b-c_d@sub.domain.co.uk')).toBe(true);
        expect(isLightningRefundTarget(`${'a'.repeat(189)}@wallet.com`)).toBe(true); // 200 characters: the proxy's cap
    });
    it('refuses what Flashnet or the proxy would refuse', () => {
        expect(isLightningRefundTarget('')).toBe(false);
        expect(isLightningRefundTarget(null)).toBe(false);
        expect(isLightningRefundTarget('bob@ln.io')).toBe(false); // nine characters: under the proxy's floor
        expect(isLightningRefundTarget(`${'a'.repeat(190)}@wallet.com`)).toBe(false); // 201: over its cap
        expect(isLightningRefundTarget('name+tag@wallet.com')).toBe(false); // a plus is outside the proxy's set
        expect(isLightningRefundTarget('name@wallet')).toBe(false); // no dot in the domain
        expect(isLightningRefundTarget('name@@wallet.com')).toBe(false);
        expect(isLightningRefundTarget('LNURL1DP68GURN8GHJ7MRWW4EXCTNXD9SHG6NPVCHXXMMD9AKXUATJDSKHQCTE')).toBe(false);
        expect(isLightningRefundTarget(INVOICE_20000)).toBe(false);
        expect(isLightningRefundTarget('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(false);
    });
    it('normalises to trimmed lower case, and blank to null', () => {
        expect(normalizeLightningRefundTarget('  Name@Strike.ME ')).toBe('name@strike.me');
        expect(normalizeLightningRefundTarget('   ')).toBeNull();
        expect(normalizeLightningRefundTarget(undefined)).toBeNull();
    });
});

describe('lightningRefundPrefill', () => {
    it('offers the Strike handle first, then the CoinOS username', () => {
        expect(lightningRefundPrefill({ strikeUsername: 'Alice', coinosUsername: 'alice2' })).toBe('alice@strike.me');
        expect(lightningRefundPrefill({ strikeUsername: null, coinosUsername: 'alice2' })).toBe('alice2@coinos.io');
        expect(lightningRefundPrefill({ strikeUsername: '', coinosUsername: ' ' })).toBeNull();
        expect(lightningRefundPrefill({})).toBeNull();
    });
    it('skips a handle that would not pass as a refund target', () => {
        expect(lightningRefundPrefill({ strikeUsername: 'a b', coinosUsername: 'ok_user' })).toBe('ok_user@coinos.io');
        expect(lightningRefundPrefill({ strikeUsername: 'x+y' })).toBeNull();
    });
});

describe('knownLightningRefundTarget', () => {
    it('prefers the remembered target, then the prefill, else nothing', () => {
        expect(knownLightningRefundTarget({ remembered: 'Me@Wallet.com', prefill: 'alice@strike.me' })).toBe('me@wallet.com');
        expect(knownLightningRefundTarget({ remembered: null, prefill: 'alice@strike.me' })).toBe('alice@strike.me');
        expect(knownLightningRefundTarget({})).toBeNull();
    });
    it('ignores a remembered value that is not a valid target any more', () => {
        expect(knownLightningRefundTarget({ remembered: 'bad', prefill: 'alice@strike.me' })).toBe('alice@strike.me');
        expect(knownLightningRefundTarget({ remembered: 'bad', prefill: 'worse' })).toBeNull();
    });
});

describe('depositAssetForSale', () => {
    it('quotes the Bark Vault over Lightning on that rail and on chain otherwise', () => {
        expect(depositAssetForSale('ark', 'lightning')).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(depositAssetForSale('ark', 'onchain')).toEqual(ONCHAIN_BTC_DEPOSIT);
        expect(depositAssetForSale('ark')).toEqual(ONCHAIN_BTC_DEPOSIT);
    });
    it('always quotes the on-chain vaults on chain, whatever rail is asked for', () => {
        expect(depositAssetForSale('hot', 'lightning')).toEqual(ONCHAIN_BTC_DEPOSIT);
        expect(depositAssetForSale('cold', 'lightning')).toEqual(ONCHAIN_BTC_DEPOSIT);
    });
    it('reads the rail back from a prepared sale', () => {
        expect(railOfSale({ deposit: LIGHTNING_BTC_DEPOSIT })).toBe('lightning');
        expect(railOfSale({ deposit: ONCHAIN_BTC_DEPOSIT })).toBe('onchain');
    });
});

describe('eligibleSaleSources', () => {
    const balances = [
        { source: 'hot' as const, spendableSats: 50_000 },
        { source: 'cold' as const, spendableSats: 20_000 },
        { source: 'ark' as const, spendableSats: 20_001 },
    ];
    it('keeps the wallets holding more than the amount, in the order given', () => {
        expect(eligibleSaleSources(balances, 20_000)).toEqual(['hot', 'ark']);
    });
    it('leaves out a wallet holding exactly the amount, since the fee comes on top', () => {
        expect(eligibleSaleSources(balances, 20_000)).not.toContain('cold');
    });
    it('offers nothing for an empty or unreadable amount', () => {
        expect(eligibleSaleSources(balances, 0)).toEqual([]);
        expect(eligibleSaleSources(balances, NaN)).toEqual([]);
    });
    it('treats an unreadable balance as nothing to sell', () => {
        expect(eligibleSaleSources([{ source: 'ark', spendableSats: NaN }], 1)).toEqual([]);
    });
});

describe('checkSaleAmount', () => {
    const pair = { min: '0.00001200', max: '1.5' };
    it('accepts an amount inside the bounds', () => {
        expect(checkSaleAmount('0.0002', pair)).toEqual({ ok: true });
        expect(checkSaleAmount('0.00001200', pair)).toEqual({ ok: true });
    });
    it('names the floor, in bitcoin, below it', () => {
        expect(checkSaleAmount('0.00001', pair)).toEqual({ ok: false, code: 'BELOW_MINIMUM', minBtc: '0.00001200' });
    });
    it('names the ceiling above it', () => {
        expect(checkSaleAmount('2', pair)).toEqual({ ok: false, code: 'ABOVE_MAXIMUM', maxBtc: '1.5' });
    });
    it('refuses nothing, zero and nonsense as empty', () => {
        expect(checkSaleAmount('', pair)).toEqual({ ok: false, code: 'EMPTY' });
        expect(checkSaleAmount('0', pair)).toEqual({ ok: false, code: 'EMPTY' });
        expect(checkSaleAmount('abc', pair)).toEqual({ ok: false, code: 'EMPTY' });
    });
    it('throws the bound that was crossed as the quote path would', () => {
        expect(() => assertSaleAmount('0.00001', pair)).toThrow(AmountOutOfRangeError);
        try {
            assertSaleAmount('2', pair);
        } catch (error) {
            expect((error as AmountOutOfRangeError).max).toBe('1.5');
            expect((error as AmountOutOfRangeError).min).toBeUndefined();
        }
        expect(() => assertSaleAmount('0.0002', pair)).not.toThrow();
    });
});

describe('prepareBitcoinSale over Lightning', () => {
    const request = { amountBtc: '0.0002', settleAddress: TRON_ADDRESS, refundAddress: 'user@example.com' };

    it('books the quote with the Lightning deposit asset', async () => {
        requestQuote.mockResolvedValue(lightningQuote());
        const sale = await prepareBitcoinSale({ ...request, deposit: LIGHTNING_BTC_DEPOSIT });
        expect(requestQuote.mock.calls[0][0]).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(sale.deposit).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(sale.depositAddress).toBe(INVOICE_20000);
        expect(sale.depositSats).toBe(20000);
    });

    it('still books on chain when no deposit asset is named', async () => {
        requestQuote.mockResolvedValue(quote());
        const sale = await prepareBitcoinSale(request);
        expect(requestQuote.mock.calls[0][0]).toEqual(ONCHAIN_BTC_DEPOSIT);
        expect(sale.deposit).toEqual(ONCHAIN_BTC_DEPOSIT);
        expect(sale.depositSats).toBe(20000);
    });

    it('refuses a Lightning quote whose invoice asks for a different amount', async () => {
        requestQuote.mockResolvedValue(quote({ depositAsset: LIGHTNING_BTC_DEPOSIT, depositAddress: INVOICE_20000, depositAmount: '0.00021' }));
        await expect(prepareBitcoinSale({ ...request, amountBtc: '0.00021', deposit: LIGHTNING_BTC_DEPOSIT })).rejects.toThrow(
            /different amount/,
        );
    });

    it('refuses a Lightning quote whose deposit address is not an invoice', async () => {
        requestQuote.mockResolvedValue(quote({ depositAsset: LIGHTNING_BTC_DEPOSIT, depositAddress: DEPOSIT_ADDRESS }));
        await expect(prepareBitcoinSale({ ...request, deposit: LIGHTNING_BTC_DEPOSIT })).rejects.toThrow(ChainSwapError);
    });

    it('reads sats off an invoice and off a bitcoin amount', () => {
        expect(invoiceSats(INVOICE_20000)).toBe(20000);
        expect(satsOfBitcoin('0.0002')).toBe(20000);
        expect(() => satsOfBitcoin('0.000000001')).toThrow(ChainSwapError);
    });
});

describe('arkDestinationForSale', () => {
    it('classifies an on-chain deposit as a bitcoin address', () => {
        expect(arkDestinationForSale({ deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: ARK_ONCHAIN_REFUND })).toEqual({
            kind: 'onchain',
            value: ARK_ONCHAIN_REFUND,
        });
    });
    it('classifies a Lightning deposit as an invoice', () => {
        expect(arkDestinationForSale({ deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: INVOICE_20000 }).kind).toBe('ln-invoice');
    });
    it('refuses a deposit of the wrong kind for its rail', () => {
        expect(() => arkDestinationForSale({ deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: ARK_ONCHAIN_REFUND })).toThrow(/invoice/);
        expect(() => arkDestinationForSale({ deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: INVOICE_20000 })).toThrow(/bitcoin address/);
        expect(() => arkDestinationForSale({ deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: 'nonsense' })).toThrow();
    });
});

describe('paying from the Bark Vault', () => {
    const fee = { feeSats: 350, grossAmountSats: 20_350, netAmountSats: 20_000, vtxosSpent: ['v1'] };
    const result = { kind: 'onchain' as const, id: 'txid-1', netAmountSats: 20_000, feeSats: 350 };

    it('asks the vault for the fee of exactly the quoted sats to the quoted address', async () => {
        const estimate = jest.fn().mockResolvedValue(fee);
        await expect(estimateArkSaleFee(prepared({ depositAddress: ARK_ONCHAIN_REFUND }), { estimate })).resolves.toEqual(fee);
        expect(estimate).toHaveBeenCalledWith({ kind: 'onchain', value: ARK_ONCHAIN_REFUND }, 20000);
    });

    it('pays exactly the quoted sats to the quoted bitcoin address', async () => {
        const send = jest.fn().mockResolvedValue(result);
        const now = () => EXPIRES_AT.getTime() - 60_000;
        await expect(payBitcoinSaleFromArk(prepared({ depositAddress: ARK_ONCHAIN_REFUND }), { send, now })).resolves.toEqual(result);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith({ kind: 'onchain', value: ARK_ONCHAIN_REFUND }, 20000);
    });

    it('still pays an on-chain deposit after the quote expired, since Flashnet keeps the address', async () => {
        const send = jest.fn().mockResolvedValue(result);
        const now = () => EXPIRES_AT.getTime() + 60_000;
        await payBitcoinSaleFromArk(prepared({ depositAddress: ARK_ONCHAIN_REFUND }), { send, now });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('pays a Lightning deposit as an invoice while the quote holds', async () => {
        const send = jest.fn().mockResolvedValue({ ...result, kind: 'ln-invoice', id: 'hash' });
        const now = () => EXPIRES_AT.getTime() - 1;
        const sale = prepared({ deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: INVOICE_20000, quote: lightningQuote() });
        await payBitcoinSaleFromArk(sale, { send, now });
        expect(send).toHaveBeenCalledWith({ kind: 'ln-invoice', value: INVOICE_20000 }, 20000);
    });

    it('refuses to pay a Lightning deposit once its quote has expired, without calling the vault', async () => {
        const send = jest.fn();
        const now = () => EXPIRES_AT.getTime();
        const sale = prepared({ deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: INVOICE_20000, quote: lightningQuote() });
        await expect(payBitcoinSaleFromArk(sale, { send, now })).rejects.toThrow(/expired/);
        expect(send).not.toHaveBeenCalled();
    });

    it('refuses before paying when the deposit is not what the rail needs', async () => {
        const send = jest.fn();
        await expect(payBitcoinSaleFromArk(prepared({ depositAddress: INVOICE_20000 }), { send, now: Date.now })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
    });

    it('lets the Ark send’s own error through unchanged', async () => {
        const failure = Object.assign(new Error('Lightning payment failed after several attempts and was refunded.'), {});
        const send = jest.fn().mockRejectedValue(failure);
        await expect(payBitcoinSaleFromArk(prepared({ depositAddress: ARK_ONCHAIN_REFUND }), { send, now: Date.now })).rejects.toBe(failure);
    });
});

describe('saleTooSmallFloor', () => {
    const { saleTooSmallFloor } = require('../../src/services/tron/sellSource') as typeof import('../../src/services/tron/sellSource');

    it('reads the dollar floor Flashnet names', () => {
        const error = new Error(
            'Order too small to fund execution gas: source gas reserve exceeds 2500 bps of its input; the estimated minimum order size is ~$41.34',
        );
        expect(saleTooSmallFloor(error)).toBe('$41.34');
    });

    it('recognises the gas reimbursement refusal without a figure', () => {
        expect(saleTooSmallFloor(new Error('Quoted output does not cover swap gas reimbursements'))).toBe('');
    });

    it('leaves other errors alone', () => {
        expect(saleTooSmallFloor(new Error('Flashnet is unavailable'))).toBeNull();
        expect(saleTooSmallFloor(undefined)).toBeNull();
    });
});

describe('classifyArkFeeFailure', () => {
    const endpoints = { chainUrls: ['https://blockstream.info/api'], arkUrl: 'https://ark.second.tech' };

    it('recognises the vault not having enough after the fee', () => {
        const failure = classifyArkFeeFailure(new Error('Insufficient funds: need 100412 sat, have 100000 sat'), endpoints);
        expect(failure.kind).toBe('not_enough');
        expect(failure.raw).toContain('Insufficient funds');
    });
    it('recognises the exit guard, an SDK refusal of the address, and an unreachable Ark server', () => {
        expect(classifyArkFeeFailure(new Error('Emergency exit in progress'), endpoints).kind).toBe('exit_in_progress');
        expect(classifyArkFeeFailure({ tag: 'PaymentMethodParsingError', message: 'Unsupported' }, endpoints).kind).toBe(
            'unsupported_destination',
        );
        const server = classifyArkFeeFailure(
            new Error('transport error: failed to connect to https://ark.second.tech: dns error'),
            endpoints,
        );
        expect(server.kind).toBe('network');
        expect(server.detail).toBeTruthy();
    });
    it('leaves the rest unknown but keeps the text for the log', () => {
        const failure = classifyArkFeeFailure(new Error('something odd'), endpoints);
        expect(failure.kind).toBe('unknown');
        expect(failure.raw).toBe('something odd');
        expect(classifyArkFeeFailure(undefined, endpoints)).toEqual({ kind: 'unknown', detail: null, raw: '' });
    });
});

describe('selling from a CoinOS account', () => {
    const T0 = 1797000000000;
    const lightningSale = {
        deposit: LIGHTNING_BTC_DEPOSIT,
        depositAddress: INVOICE_20000,
        depositSats: 20000,
        quote: { expiresAt: new Date(T0 + 120_000) } as any,
    };

    it('is a Lightning sale source, quoted on the Lightning route whatever rail is asked for', () => {
        expect(isBitcoinSaleSource('coinos')).toBe(true);
        expect(isLightningSaleSource('coinos')).toBe(true);
        expect(isLightningSaleSource('strike')).toBe(true);
        expect(isLightningSaleSource('ark')).toBe(false);
        expect(isLightningSaleSource('hot')).toBe(false);
        expect(depositAssetForSale('coinos')).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(depositAssetForSale('coinos', 'onchain')).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(eligibleSaleSources([{ source: 'coinos', spendableSats: 20001 }], 20000)).toEqual(['coinos']);
        expect(eligibleSaleSources([{ source: 'coinos', spendableSats: 20000 }], 20000)).toEqual([]);
    });

    it('takes the quote invoice, and names CoinOS when the quote is not one it can pay', () => {
        expect(lightningInvoiceForSale(lightningSale, 'coinos')).toBe(INVOICE_20000);
        expect(() => lightningInvoiceForSale({ deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: 'bc1qdeposit' }, 'coinos')).toThrow(
            /no Lightning invoice for CoinOS/,
        );
    });

    it("keeps back the CoinOS rail's own headroom, which is calibrated apart from Strike's", async () => {
        // The CoinOS rail keeps 0.6% with a 2-sat floor; the Strike rail has its own figure.
        const coinosReserve = jest.fn(async (sats: number) => Math.max(2, Math.ceil(sats * 0.006)));
        await expect(estimateLightningSaleReserve({ depositSats: 20000 }, 'coinos', { feeReserve: coinosReserve })).resolves.toEqual({
            reserveSats: 120,
            grossAtMostSats: 20120,
        });
        await expect(estimateLightningSaleReserve({ depositSats: 100 }, 'coinos', { feeReserve: coinosReserve })).resolves.toEqual({
            reserveSats: 2,
            grossAtMostSats: 102,
        });
    });

    it('pays the invoice for exactly the deposit while the quote holds, with no fee figure since CoinOS gives none', async () => {
        const pay = jest.fn().mockResolvedValue({ id: 'coinos-payment-1' });
        const deps = { available: () => true, pay, now: () => T0 + 1000 };
        await expect(payBitcoinSaleFromLightningAccount(lightningSale, 'coinos', deps)).resolves.toEqual({ id: 'coinos-payment-1', feeSats: null });
        expect(pay).toHaveBeenCalledWith(INVOICE_20000, 20000);
    });

    it('refuses before asking CoinOS when it is not connected or the quote has expired, naming CoinOS', async () => {
        const pay = jest.fn();
        await expect(
            payBitcoinSaleFromLightningAccount(lightningSale, 'coinos', { available: () => false, pay, now: () => T0 }),
        ).rejects.toThrow(/CoinOS is not connected/);
        await expect(
            payBitcoinSaleFromLightningAccount(lightningSale, 'coinos', { available: () => true, pay, now: () => T0 + 120_000 }),
        ).rejects.toThrow(/expired/);
        expect(pay).not.toHaveBeenCalled();
    });

    it('lets a pending CoinOS payment through as pending, never as a failure', async () => {
        const pending = Object.assign(new Error('Coinos did not confirm the payment in time.'), { name: 'PaymentPendingError' });
        const pay = jest.fn().mockRejectedValue(pending);
        await expect(
            payBitcoinSaleFromLightningAccount(lightningSale, 'coinos', { available: () => true, pay, now: () => T0 }),
        ).rejects.toBe(pending);
        expect(isSalePaymentPending(pending)).toBe(true);
    });
});

describe('selling from a Strike account', () => {
    const T0 = 1797000000000;
    const lightningSale = {
        deposit: LIGHTNING_BTC_DEPOSIT,
        depositAddress: INVOICE_20000,
        depositSats: 20000,
        quote: { expiresAt: new Date(T0 + 120_000) } as any,
    };

    it('is a sale source, quoted on the Lightning route whatever rail is asked for', () => {
        expect(isBitcoinSaleSource('strike')).toBe(true);
        expect(depositAssetForSale('strike')).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(depositAssetForSale('strike', 'onchain')).toEqual(LIGHTNING_BTC_DEPOSIT);
        expect(eligibleSaleSources([{ source: 'strike', spendableSats: 20001 }], 20000)).toEqual(['strike']);
    });

    it('takes the quote invoice, and refuses a quote Strike cannot pay', () => {
        expect(strikeInvoiceForSale(lightningSale)).toBe(INVOICE_20000);
        expect(() => strikeInvoiceForSale({ deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: 'bc1qdeposit' })).toThrow(
            /no Lightning invoice/,
        );
        expect(() => strikeInvoiceForSale({ deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: 'bc1qdeposit' })).toThrow(
            /no Lightning invoice/,
        );
    });

    it("keeps back the rail's own headroom for the routing fee", async () => {
        const feeReserve = jest.fn(async (sats: number) => Math.max(10, Math.ceil(sats * 0.01)));
        await expect(estimateStrikeSaleReserve({ depositSats: 20000 }, { feeReserve })).resolves.toEqual({
            reserveSats: 200,
            grossAtMostSats: 20200,
        });
        await expect(estimateStrikeSaleReserve({ depositSats: 20000 }, { feeReserve: async () => -5 })).resolves.toEqual({
            reserveSats: 0,
            grossAtMostSats: 20000,
        });
    });

    it('pays the invoice for exactly the deposit while the quote holds, and carries the fee when Strike names one', async () => {
        const pay = jest.fn().mockResolvedValue({ id: 'strike-payment-1', feeSats: 12 });
        const deps = { available: () => true, pay, now: () => T0 + 1000 };
        await expect(payBitcoinSaleFromStrike(lightningSale, deps)).resolves.toEqual({ id: 'strike-payment-1', feeSats: 12 });
        expect(pay).toHaveBeenCalledWith(INVOICE_20000, 20000);
        const bare = { available: () => true, pay: jest.fn().mockResolvedValue({ id: 'p2' }), now: () => T0 };
        await expect(payBitcoinSaleFromStrike(lightningSale, bare)).resolves.toEqual({ id: 'p2', feeSats: null });
    });

    it('refuses before asking Strike when it is not connected, the quote has expired, or the quote is on chain', async () => {
        const pay = jest.fn();
        await expect(
            payBitcoinSaleFromStrike(lightningSale, { available: () => false, pay, now: () => T0 }),
        ).rejects.toThrow(/not connected/);
        await expect(
            payBitcoinSaleFromStrike(lightningSale, { available: () => true, pay, now: () => T0 + 120_000 }),
        ).rejects.toThrow(/expired/);
        await expect(
            payBitcoinSaleFromStrike(
                { ...lightningSale, deposit: ONCHAIN_BTC_DEPOSIT, depositAddress: 'bc1qdeposit' },
                { available: () => true, pay, now: () => T0 },
            ),
        ).rejects.toThrow(/no Lightning invoice/);
        expect(pay).not.toHaveBeenCalled();
    });

    it('tells a pending Strike payment apart from a failure by its error name', () => {
        const pending = Object.assign(new Error('still settling'), { name: 'PaymentPendingError' });
        expect(isSalePaymentPending(pending)).toBe(true);
        expect(isSalePaymentPending(new Error('BALANCE_TOO_LOW'))).toBe(false);
        expect(isSalePaymentPending(undefined)).toBe(false);
    });

    it('reads the bitcoin balance Strike reported, in whole sats, and nothing when there is none', () => {
        expect(strikeBitcoinSats([{ currency: 'BTC', available: '0.00053032' }, { currency: 'USD', available: '10' }])).toBe(53032);
        expect(strikeBitcoinSats([{ currency: 'USD', available: '10' }, { currency: 'BTC', available: 0.001 }])).toBe(100000);
        expect(strikeBitcoinSats([{ currency: 'USD', available: '10' }])).toBe(0);
        expect(strikeBitcoinSats(null)).toBe(0);
        expect(strikeBitcoinSats([{ currency: 'BTC', available: 'nope' }])).toBe(0);
    });
});

