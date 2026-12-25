/**
 * A USDT swap paying its bitcoin into one of the app's Lightning wallets:
 * which wallets qualify, the bounds checked before an invoice is asked for,
 * and the lifetime Strike gives an invoice that no rail of ours will pay.
 */

import { invoiceForSwapPayout, isLightningPayoutWallet, payoutBoundProblem } from '../../src/screens/UsdtSwapConfirm/lightningPayout';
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
        };
    }
});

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
    it('asks the Strike rail for exactly the quoted sats, naming no paying rail', async () => {
        await expect(invoiceForSwapPayout('strike', 53032)).resolves.toBe('lnbc1strike');
        expect(mockProviders.strike.createInvoice).toHaveBeenCalledWith(53032, 'Swap USDT to bitcoin');
        expect(mockProviders.strike.createInvoice.mock.calls[0]).toHaveLength(2);
    });

    it('refuses a fraction of a sat, nothing, or a negative amount before asking any wallet', async () => {
        for (const sats of [0, -5, 12.5, Number.NaN]) {
            expect(payoutBoundProblem('strike', sats)).toMatch(/too small/);
            await expect(invoiceForSwapPayout('strike', sats)).rejects.toThrow(/too small/);
        }
        expect(mockProviders.strike.createInvoice).not.toHaveBeenCalled();
        expect(payoutBoundProblem('strike', 1)).toBeNull();
    });

    it('says when Strike is not connected, with nothing asked of it', async () => {
        mockProviders.strike.isAvailable.mockReturnValue(false);
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow('Strike is not connected right now.');
        expect(mockProviders.strike.createInvoice).not.toHaveBeenCalled();
    });

    it('asks the Strike account first, and refuses with our wording when it cannot receive', async () => {
        mockGetStrikeProfile.mockResolvedValue({ canReceive: false, currencies: [{ currency: 'BTC', isInvoiceable: false }] });
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow(/cannot receive payments right now/);
        expect(mockProviders.strike.createInvoice).not.toHaveBeenCalled();
        // The other rails are not asked about Strike.
        await expect(invoiceForSwapPayout('coinos', 1000)).resolves.toBe('lnbc1coinos');
        expect(mockGetStrikeProfile).toHaveBeenCalledTimes(1);
    });

    it('does not hold an unreadable profile against the account', async () => {
        mockGetStrikeProfile.mockRejectedValue(new Error('offline'));
        await expect(invoiceForSwapPayout('strike', 1000)).resolves.toBe('lnbc1strike');
        mockGetStrikeProfile.mockResolvedValue(undefined);
        await expect(invoiceForSwapPayout('strike', 1000)).resolves.toBe('lnbc1strike');
    });

    it("passes on Strike's own refusal, and refuses an empty answer", async () => {
        mockProviders.strike.createInvoice.mockRejectedValueOnce(new Error('Strike not logged in. Please log into Strike first.'));
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow('Strike not logged in. Please log into Strike first.');
        mockProviders.strike.createInvoice.mockResolvedValueOnce(undefined);
        await expect(invoiceForSwapPayout('strike', 1000)).rejects.toThrow(/did not give an invoice/);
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
