/**
 * A USDT swap paying its bitcoin into one of the app's Lightning wallets:
 * which wallets qualify, the open or sized invoice each gives, the bounds
 * checked before a sized one is asked for, the review's figures from the
 * Lightning route, and the lifetime Strike gives an invoice that no rail of
 * ours will pay (the Lightning swap engine still asks Strike for those).
 */

import {
    invoiceForSwapPayout,
    isLightningPayoutWallet,
    isSwapPayoutWallet,
    lightningPayoutFigures,
    offersOpenInvoice,
    payoutBoundProblem,
    priceLightningPayout,
    sizedPayoutFloor,
} from '../../src/screens/UsdtSwapConfirm/lightningPayout';
import coinosProvider from '../../src/services/lightningSwap/providers/coinos';
import strikeProvider from '../../src/services/lightningSwap/providers/strike';

const mockCreateInvoice = jest.fn();
const mockCoinosCreateInvoice = jest.fn();
const mockProviders: Record<string, any> = {};
const mockGetPair = jest.fn();
const mockPayoutFloor = jest.fn();
// The backend's terms as published on 2026-09-19: a 2.47 USDT Relay charge,
// a 1% margin and $1.10 of energy grossed up for the 20% Flashnet keeps, and
// nothing quoted under 15 USDT.
const mockTerms = { charge: '2.47', flatFee: '1.375', rateFee: '0.0125', minimum: '15' };

jest.mock('@Cypher/api/flashnetAPIs', () => ({
    getFlashnetPair: (...args: any[]) => mockGetPair(...args),
    getFlashnetPayoutFloor: (...args: any[]) => mockPayoutFloor(...args),
    getTronConversionTerms: async () => mockTerms,
}));
jest.mock('@Cypher/services/tron/conversion', () => ({ USDT_ON_TRON: { coin: 'usdt', network: 'tron' } }));

jest.mock('@Cypher/services/lightningSwap', () => ({
    getLightningSwapProvider: (id: string) => mockProviders[id],
}));
// The provider registers itself on load; the registry pulls every provider
// in, which is a cycle the app's entry module breaks and a direct import does not.
jest.mock('@Cypher/services/lightningSwap/registry', () => ({ register: jest.fn() }));
jest.mock('@Cypher/api/strikeAPIs', () => ({
    createInvoice: (...args: any[]) => mockCreateInvoice(...args),
    pollStrikePaymentUntilTerminal: jest.fn(),
    sendStrikeLightningPayment: jest.fn(),
}));
jest.mock('@Cypher/api/coinOSApis', () => ({
    createInvoice: (...args: any[]) => mockCoinosCreateInvoice(...args),
    sendLightningPayment: jest.fn(),
}));
jest.mock('@Cypher/stores/authStore', () => ({
    __esModule: true,
    default: { getState: () => ({ isStrikeAuth: true, isAuth: true }) },
}));
jest.mock('@Cypher/services/featureFlags', () => ({ isStrikeAllowed: () => true, isCoinosAllowed: () => true }));
jest.mock('@Cypher/stores/eventLogStore', () => ({ recordEvent: jest.fn() }));
jest.mock('@Cypher/assets/images', () => ({ StrikeFull: 1, CoinOS: 2 }));

beforeEach(() => {
    mockCreateInvoice.mockReset();
    mockCoinosCreateInvoice.mockReset();
    for (const id of ['coinos', 'ark']) {
        mockProviders[id] = {
            displayName: id === 'coinos' ? 'CoinOS' : 'Bark Vault',
            isAvailable: jest.fn(() => true),
            createInvoice: jest.fn(async () => `lnbc1${id}`),
            // Only the CoinOS rail writes an invoice with no amount, as the real one does.
            ...(id === 'coinos' ? { createOpenInvoice: jest.fn(async () => 'lnbc1coinosopen') } : {}),
        };
    }
});

// What the Lightning route priced on 2026-12-25 for 17.86 USDT, less the
// backend's share, as getFlashnetPair hands it over.
const lightningPair = {
    depositAsset: { coin: 'usdt', network: 'tron' },
    settleAsset: { coin: 'btc', network: 'lightning' },
    min: '4.645',
    max: '100000',
    rate: '0.0000178957',
    fixedCost: '3.845',
    minSettleAmount: '0.00031798',
} as const;

describe('which wallets a swap can pay into', () => {
    it('counts CoinOS and the Bark Vault over Lightning, leaves the vaults to their addresses, and never Strike', () => {
        expect(isLightningPayoutWallet('coinos')).toBe(true);
        expect(isLightningPayoutWallet('ark')).toBe(true);
        expect(isLightningPayoutWallet('hot')).toBe(false);
        expect(isLightningPayoutWallet('cold')).toBe(false);
        expect(isLightningPayoutWallet('strike')).toBe(false);
    });

    it('offers every swap wallet but Strike as a destination, which still sells', () => {
        expect((['strike', 'coinos', 'ark', 'hot', 'cold'] as const).filter(isSwapPayoutWallet)).toEqual(['coinos', 'ark', 'hot', 'cold']);
    });
});

describe('getting the payout invoice', () => {
    it('asks CoinOS for an open invoice, so the USDT stays the amount and the quote is exact-in', async () => {
        expect(offersOpenInvoice('coinos')).toBe(true);
        await expect(invoiceForSwapPayout('coinos', 28000)).resolves.toEqual({ bolt11: 'lnbc1coinosopen', open: true });
        expect(mockProviders.coinos.createOpenInvoice).toHaveBeenCalledTimes(1);
        // No paying rail named: Flashnet pays it.
        expect(mockProviders.coinos.createOpenInvoice.mock.calls[0]).toHaveLength(0);
        expect(mockProviders.coinos.createInvoice).not.toHaveBeenCalled();
    });

    it('asks a rail that cannot leave the amount open for exactly the sats, naming no paying rail', async () => {
        expect(offersOpenInvoice('ark')).toBe(false);
        await expect(invoiceForSwapPayout('ark', 53032)).resolves.toEqual({ bolt11: 'lnbc1ark', open: false });
        expect(mockProviders.ark.createInvoice).toHaveBeenCalledWith(53032, 'Swap USDT to bitcoin');
        expect(mockProviders.ark.createInvoice.mock.calls[0]).toHaveLength(2);
    });

    it('refuses a fraction of a sat, nothing, or a negative amount before asking a sizing wallet', async () => {
        for (const sats of [0, -5, 12.5, Number.NaN]) {
            expect(payoutBoundProblem('ark', sats)).toMatch(/too small/);
            await expect(invoiceForSwapPayout('ark', sats)).rejects.toThrow(/too small/);
        }
        expect(mockProviders.ark.createInvoice).not.toHaveBeenCalled();
        expect(payoutBoundProblem('ark', 1)).toBeNull();
        // An open invoice carries no amount, so there is none to check.
        await expect(invoiceForSwapPayout('coinos', 0)).resolves.toEqual({ bolt11: 'lnbc1coinosopen', open: true });
    });

    it('says when the wallet is not connected, with nothing asked of it', async () => {
        mockProviders.coinos.isAvailable.mockReturnValue(false);
        await expect(invoiceForSwapPayout('coinos', 1000)).rejects.toThrow('CoinOS is not connected right now.');
        expect(mockProviders.coinos.createOpenInvoice).not.toHaveBeenCalled();
    });

    it("passes on the wallet's own refusal, and refuses an empty answer", async () => {
        mockProviders.coinos.createOpenInvoice.mockRejectedValueOnce(new Error('Coinos session expired.'));
        await expect(invoiceForSwapPayout('coinos', 1000)).rejects.toThrow('Coinos session expired.');
        mockProviders.coinos.createOpenInvoice.mockResolvedValueOnce(undefined);
        await expect(invoiceForSwapPayout('coinos', 1000)).rejects.toThrow(/did not give an invoice/);
    });
});

describe('the CoinOS rail writing an open invoice', () => {
    it('sends a lightning invoice request with no amount, and returns the bolt11', async () => {
        mockCoinosCreateInvoice.mockResolvedValue({ hash: 'lnbc1coinosreal', amount: 0 });
        await expect(coinosProvider.createOpenInvoice!()).resolves.toBe('lnbc1coinosreal');
        expect(mockCoinosCreateInvoice).toHaveBeenCalledTimes(1);
        const request = mockCoinosCreateInvoice.mock.calls[0][0];
        expect(request.type).toBe('lightning');
        expect(request).not.toHaveProperty('amount');
    });

    it("tells CoinOS's reason when it gives none, in our words", async () => {
        mockCoinosCreateInvoice.mockResolvedValue({ message: 'node is busy' });
        await expect(coinosProvider.createOpenInvoice!()).rejects.toThrow(/node is busy/);
        mockCoinosCreateInvoice.mockResolvedValue({});
        await expect(coinosProvider.createOpenInvoice!()).rejects.toThrow(/invoice/i);
    });
});

describe("the review's figures for a Lightning payout", () => {
    it('prices the payout from the Lightning route, with its at-least for an open invoice', () => {
        const figures = lightningPayoutFigures(lightningPair, '17.86', true, mockTerms);
        // 17.86 at the route's rate, not the on-chain rate the card showed.
        expect(figures.receiveBtc).toBe('0.00031961');
        expect(figures.atLeastSats).toBe('31798');
        expect(figures.invoiceSats).toBeNull();
        expect(figures.floorUsdt).toBeNull();
    });

    it('sizes the invoice from what Flashnet converts once our fee is off the deposit, less the headroom, and shows that as what arrives', () => {
        const figures = lightningPayoutFigures(lightningPair, '17.86', false, mockTerms);
        // 17.86 deposited leaves Flashnet 13.642635 USDT after our fee as the
        // backend sizes it on an exact-out quote and after Relay's charge. At
        // the venue's own rate (ours with the proportional fee put back) that
        // buys 24,723 sats, and 1% is kept off for the price moving.
        expect(figures.invoiceSats).toBe(24476);
        expect(figures.receiveBtc).toBe('0.00024476');
        expect(figures.atLeastSats).toBeNull();
        expect(figures.floorUsdt).toBeNull();
        // Until 2026-12-31 the invoice was the whole 17.86 at the rate, 31,961
        // sats, which cost about 19.4 USDT to pay.
        expect(figures.invoiceSats).toBeLessThan(31961);
    });

    it("names the backend's minimum in the user's terms when the deposit after our fee is under it", () => {
        const figures = lightningPayoutFigures(lightningPair, '16', false, mockTerms);
        // 16 leaves 14.26 after the fee, under the 15 the backend quotes from;
        // 16.75 is the least that leaves 15.
        expect(figures.floorUsdt).toBe('16.75');
        expect(figures.invoiceSats).toBe(21146);
    });

    it('sizes nothing from a deposit the fee would eat', () => {
        const figures = lightningPayoutFigures(lightningPair, '3', false, mockTerms);
        expect(figures.invoiceSats).toBe(0);
        expect(figures.receiveBtc).toBe('0');
        expect(figures.floorUsdt).toBe('16.75');
    });

    it("names the route's floor when the USDT is under it, and no at-least the route did not state", () => {
        const figures = lightningPayoutFigures({ ...lightningPair, min: '18.65', minSettleAmount: undefined }, '17.86', true, mockTerms);
        expect(figures.floorUsdt).toBe('18.65');
        expect(figures.atLeastSats).toBeNull();
        expect(lightningPayoutFigures({ ...lightningPair, min: '18.65' }, '18.65', true, mockTerms).floorUsdt).toBeNull();
        // Sized, the higher of the route's floor and the backend's is told.
        expect(lightningPayoutFigures({ ...lightningPair, min: '18.65' }, '16', false, mockTerms).floorUsdt).toBe('18.65');
    });
});

describe('pricing the Lightning route for a payout', () => {
    beforeEach(() => {
        mockGetPair.mockReset().mockResolvedValue(lightningPair);
        mockPayoutFloor.mockReset();
    });

    it("prices an open invoice at the user's USDT and asks nothing more of the route", async () => {
        const pricing = await priceLightningPayout('coinos', '17.86', mockTerms);
        expect(mockGetPair).toHaveBeenCalledWith({ coin: 'usdt', network: 'tron' }, { coin: 'btc', network: 'lightning' }, '17.86');
        expect(mockPayoutFloor).not.toHaveBeenCalled();
        expect(pricing.pair).toBe(lightningPair);
        expect(pricing.figures.invoiceSats).toBeNull();
    });

    it('prices a sized invoice at what Flashnet converts after our fee, then checks the route pays it', async () => {
        mockPayoutFloor.mockResolvedValue({ settleAmount: '0.00024476', depositAmount: '13.7' });
        const pricing = await priceLightningPayout('ark', '17.86', mockTerms);
        expect(mockGetPair.mock.calls[0][2]).toBe('13.642635');
        expect(mockPayoutFloor).toHaveBeenCalledWith({ coin: 'usdt', network: 'tron' }, { coin: 'btc', network: 'lightning' }, '0.00024476');
        expect(pricing.figures.invoiceSats).toBe(24476);
        expect(pricing.figures.floorUsdt).toBeNull();
    });

    it('carries the least to enter when the route only pays a larger payout', async () => {
        // The route first priced 31,000 sats, for which Flashnet wanted 17.396
        // USDT before our fee (2026-12-29).
        mockPayoutFloor.mockResolvedValue({ settleAmount: '0.00031', depositAmount: '17.396' });
        const pricing = await priceLightningPayout('ark', '17.86', mockTerms);
        expect(pricing.figures.floorUsdt).toBe('21.82');
        expect(pricing.figures.invoiceSats).toBe(24476);
    });

    it('leaves the figures as priced when the route cannot be asked, for the quote step to refuse', async () => {
        mockPayoutFloor.mockRejectedValue(new Error('Could not reach Flashnet'));
        const pricing = await priceLightningPayout('ark', '17.86', mockTerms);
        expect(pricing.figures.floorUsdt).toBeNull();
        expect(pricing.figures.invoiceSats).toBe(24476);
    });

    it('does not ask the route about an invoice already known to be under a floor', async () => {
        const pricing = await priceLightningPayout('ark', '16', mockTerms);
        expect(pricing.figures.floorUsdt).toBe('16.75');
        expect(mockPayoutFloor).not.toHaveBeenCalled();
    });
});

describe('the least to enter once the route refused a sized invoice', () => {
    beforeEach(() => mockPayoutFloor.mockReset());

    it('works the smallest payout the route prices back to the amount to enter', async () => {
        mockPayoutFloor.mockResolvedValue({ settleAmount: '0.00031', depositAmount: '17.396' });
        await expect(sizedPayoutFloor('0.00029086')).resolves.toBe('21.82');
        expect(mockPayoutFloor).toHaveBeenCalledWith({ coin: 'usdt', network: 'tron' }, { coin: 'btc', network: 'lightning' }, '0.00029086');
    });

    it('says nothing when the route cannot be made to say', async () => {
        mockPayoutFloor.mockRejectedValue(new Error('nothing priced'));
        await expect(sizedPayoutFloor('0.00029086')).resolves.toBeNull();
    });
});

describe("the Strike rail's invoice lifetime", () => {
    it('gives an invoice no rail of ours pays an hour, keeping a minute for CoinOS and ten for the Bark Vault', async () => {
        mockCreateInvoice.mockResolvedValue({ bolt11: { invoice: 'lnbc1strikeinvoice' } });
        await expect(strikeProvider.createInvoice(53032, 'Swap USDT to bitcoin')).resolves.toBe('lnbc1strikeinvoice');
        expect(mockCreateInvoice).toHaveBeenLastCalledWith({
            bolt11: { amount: { amount: '0.00053032', currency: 'BTC' }, expiryInSeconds: 3600 },
            targetCurrency: 'BTC',
        });
        await strikeProvider.createInvoice(1000, 'swap', 'coinos');
        expect(mockCreateInvoice.mock.calls[1][0].bolt11.expiryInSeconds).toBe(60);
        await strikeProvider.createInvoice(1000, 'swap', 'ark');
        expect(mockCreateInvoice.mock.calls[2][0].bolt11.expiryInSeconds).toBe(600);
    });
});
