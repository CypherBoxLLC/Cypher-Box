/**
 * A USDT swap paying its bitcoin into one of the app's Lightning wallets:
 * which wallets qualify, the bounds checked before an invoice is asked for,
 * and the lifetime Strike gives an invoice that no rail of ours will pay.
 */

import {
    invoiceForSwapPayout,
    isLightningPayoutWallet,
    lightningPayoutFigures,
    offersOpenInvoice,
    payoutBoundProblem,
} from '../../src/screens/UsdtSwapConfirm/lightningPayout';
import strikeProvider from '../../src/services/lightningSwap/providers/strike';

const mockCreateInvoice = jest.fn();
const mockGetStrikeProfile = jest.fn();
const mockProviders: Record<string, any> = {};

jest.mock('@Cypher/services/lightningSwap', () => ({
    getLightningSwapProvider: (id: string) => mockProviders[id],
}));
// The provider registers itself on load; the registry pulls every provider
// in, which is a cycle the app's entry module breaks and a direct import does not.
jest.mock('@Cypher/services/lightningSwap/registry', () => ({ register: jest.fn() }));
jest.mock('@Cypher/api/strikeAPIs', () => ({
    createInvoice: (...args: any[]) => mockCreateInvoice(...args),
    getStrikeProfile: (...args: any[]) => mockGetStrikeProfile(...args),
    pollStrikePaymentUntilTerminal: jest.fn(),
    sendStrikeLightningPayment: jest.fn(),
}));
jest.mock('@Cypher/stores/authStore', () => ({
    __esModule: true,
    default: { getState: () => ({ isStrikeAuth: true }) },
}));
jest.mock('@Cypher/services/featureFlags', () => ({ isStrikeAllowed: () => true }));
jest.mock('@Cypher/stores/eventLogStore', () => ({ recordEvent: jest.fn() }));
jest.mock('@Cypher/assets/images', () => ({ StrikeFull: 1 }));

beforeEach(() => {
    mockCreateInvoice.mockReset();
    mockGetStrikeProfile.mockReset();
    mockGetStrikeProfile.mockResolvedValue({ canReceive: true, currencies: [{ currency: 'BTC', isAvailable: true, isInvoiceable: true }] });
    for (const id of ['coinos', 'ark', 'strike']) {
        mockProviders[id] = {
            displayName: id === 'coinos' ? 'CoinOS' : id === 'ark' ? 'Bark Vault' : 'Strike',
            isAvailable: jest.fn(() => true),
            createInvoice: jest.fn(async () => `lnbc1${id}`),
            // Only Strike's rail writes an invoice with no amount, as the real one does.
            ...(id === 'strike' ? { createOpenInvoice: jest.fn(async () => 'lnbc1strikeopen') } : {}),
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

describe('which wallets a swap can pay over Lightning', () => {
    it('counts Strike with CoinOS and the Bark Vault, and leaves the vaults to their addresses', () => {
        expect(isLightningPayoutWallet('strike')).toBe(true);
        expect(isLightningPayoutWallet('coinos')).toBe(true);
        expect(isLightningPayoutWallet('ark')).toBe(true);
        expect(isLightningPayoutWallet('hot')).toBe(false);
        expect(isLightningPayoutWallet('cold')).toBe(false);
    });
});

describe('getting the payout invoice', () => {
    it('asks Strike for an open invoice, so the USDT stays the amount and the quote is exact-in', async () => {
        expect(offersOpenInvoice('strike')).toBe(true);
        await expect(invoiceForSwapPayout('strike', 28000)).resolves.toEqual({ bolt11: 'lnbc1strikeopen', open: true });
        expect(mockProviders.strike.createOpenInvoice).toHaveBeenCalledTimes(1);
        // No paying rail named: Flashnet pays it, and Strike gives such an invoice an hour.
        expect(mockProviders.strike.createOpenInvoice.mock.calls[0]).toHaveLength(0);
        expect(mockProviders.strike.createInvoice).not.toHaveBeenCalled();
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
        await expect(invoiceForSwapPayout('strike', 0)).resolves.toEqual({ bolt11: 'lnbc1strikeopen', open: true });
    });

    it('says when Strike is not connected, with nothing asked of it', async () => {
        mockProviders.strike.isAvailable.mockReturnValue(false);
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow('Strike is not connected right now.');
        expect(mockProviders.strike.createInvoice).not.toHaveBeenCalled();
    });

    it('asks the Strike account first, and refuses with our wording when it cannot receive', async () => {
        mockGetStrikeProfile.mockResolvedValue({ canReceive: false, currencies: [{ currency: 'BTC', isInvoiceable: false }] });
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow(/cannot receive payments right now/);
        expect(mockProviders.strike.createOpenInvoice).not.toHaveBeenCalled();
        // The other rails are not asked about Strike.
        await expect(invoiceForSwapPayout('coinos', 1000)).resolves.toEqual({ bolt11: 'lnbc1coinos', open: false });
        expect(mockGetStrikeProfile).toHaveBeenCalledTimes(1);
    });

    it('does not hold an unreadable profile against the account', async () => {
        mockGetStrikeProfile.mockRejectedValue(new Error('offline'));
        await expect(invoiceForSwapPayout('strike', 1000)).resolves.toMatchObject({ bolt11: 'lnbc1strikeopen' });
        mockGetStrikeProfile.mockResolvedValue(undefined);
        await expect(invoiceForSwapPayout('strike', 1000)).resolves.toMatchObject({ bolt11: 'lnbc1strikeopen' });
    });

    it("passes on Strike's own refusal, and refuses an empty answer", async () => {
        mockProviders.strike.createOpenInvoice.mockRejectedValueOnce(new Error('Strike not logged in. Please log into Strike first.'));
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow('Strike not logged in. Please log into Strike first.');
        mockProviders.strike.createOpenInvoice.mockResolvedValueOnce(undefined);
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow(/did not give an invoice/);
    });
});

describe("the review's figures for a Lightning payout", () => {
    it('prices the payout from the Lightning route, with its at-least for an open invoice', () => {
        const figures = lightningPayoutFigures(lightningPair, '17.86', true);
        // 17.86 at the route's rate, not the on-chain rate the card showed.
        expect(figures.receiveBtc).toBe('0.00031961');
        expect(figures.atLeastSats).toBe('31798');
        expect(figures.invoiceSats).toBeNull();
        expect(figures.floorUsdt).toBeNull();
    });

    it('sizes the invoice in whole sats from that rate when the rail cannot leave it open', () => {
        const figures = lightningPayoutFigures(lightningPair, '17.86', false);
        expect(figures.invoiceSats).toBe(31961);
        expect(figures.atLeastSats).toBeNull();
    });

    it("names the route's floor when the USDT is under it, and no at-least the route did not state", () => {
        const figures = lightningPayoutFigures({ ...lightningPair, min: '18.65', minSettleAmount: undefined }, '17.86', true);
        expect(figures.floorUsdt).toBe('18.65');
        expect(figures.atLeastSats).toBeNull();
        expect(lightningPayoutFigures({ ...lightningPair, min: '18.65' }, '18.65', true).floorUsdt).toBeNull();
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
