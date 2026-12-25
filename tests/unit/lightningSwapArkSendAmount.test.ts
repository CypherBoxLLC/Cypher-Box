/**
 * When the Bark Vault is the source of a swap, the amount it hands to the send
 * is the amount the user entered, never a number read back out of the invoice.
 *
 * The engine checks the invoice before this provider is called. Passing the
 * entered amount keeps bark's own amount rule in force behind that check, and
 * that rule runs in the native SDK, which is faked here: these tests cover the
 * amount the provider passes down, not the SDK's answer to it.
 */

import bolt11 from 'bolt11';

import arkSwapProvider from '../../src/services/lightningSwap/providers/ark';

const mockEstimateArkSendFee = jest.fn();
const mockExecuteArkSend = jest.fn();
const mockFetchArkBalance = jest.fn();

jest.mock('@Cypher/services/ark', () => ({
    __esModule: true,
    applyExpiredVtxoFilter: (balance: unknown) => balance,
    classifyArkDestination: (value: string) => ({ kind: 'ln-invoice', value }),
    createArkLightningInvoice: jest.fn(),
    estimateArkSendFee: (...args: unknown[]) => mockEstimateArkSendFee(...args),
    executeArkSend: (...args: unknown[]) => mockExecuteArkSend(...args),
    fetchArkBalance: (...args: unknown[]) => mockFetchArkBalance(...args),
    fetchArkPendingLightningReceives: async () => [],
    fetchArkVtxos: async () => ({ all: [] }),
    fetchChainTipHeight: async () => 900_000,
}));
jest.mock('@Cypher/services/ark/movementWatcher', () => ({
    __esModule: true,
    hadSuccessfulReceiveSince: () => false,
}));
jest.mock('@Cypher/stores/authStore', () => ({
    __esModule: true,
    default: { getState: () => ({ isArkAuth: true, arkMaxVtxoExitDepth: undefined }) },
}));
// The registry exports a function named `require`, which shadows the module
// loader once ts-jest compiles it to CommonJS. The provider only registers
// itself with it.
jest.mock('../../src/services/lightningSwap/registry', () => ({
    __esModule: true,
    register: jest.fn(),
}));

/** Not a wallet key. It only has to produce a signature the decoder accepts. */
const THROWAWAY_KEY = '01'.repeat(32);

/** A signed mainnet invoice for `sats`, or for no amount when `sats` is null. */
function invoiceFor(sats: number | null): string {
    const data: Record<string, unknown> = {
        timestamp: 1_700_000_000,
        tags: [
            { tagName: 'payment_hash', data: `${'00'.repeat(31)}01` },
            { tagName: 'payment_secret', data: '11'.repeat(32) },
            { tagName: 'description', data: 'swap' },
        ],
    };
    if (sats !== null) data.satoshis = sats;
    const signed = bolt11.sign(bolt11.encode(data as any), THROWAWAY_KEY);
    return signed.paymentRequest as string;
}

const ENTERED = 53_032;
const FEE = 265;

let logSpy: jest.SpyInstance;
beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    mockFetchArkBalance.mockResolvedValue({ spendableSats: 1_000_000 });
    mockEstimateArkSendFee.mockResolvedValue({ feeSats: FEE });
    mockExecuteArkSend.mockResolvedValue({ id: 'payment-hash', feeSats: FEE });
});
afterEach(() => {
    logSpy.mockRestore();
});

describe('Bark Vault as the source of a swap', () => {
    it.each([
        ['exactly the entered amount', invoiceFor(ENTERED)],
        ['more than the entered amount', invoiceFor(ENTERED + 44)],
        ['less than the entered amount', invoiceFor(ENTERED - 1)],
        ['no amount', invoiceFor(null)],
    ])('sends the entered amount when the invoice asks for %s', async (_what, invoice) => {
        const result = await arkSwapProvider.payInvoice(invoice, ENTERED, 'memo');

        expect(mockExecuteArkSend).toHaveBeenCalledTimes(1);
        expect(mockExecuteArkSend).toHaveBeenCalledWith({ kind: 'ln-invoice', value: invoice }, ENTERED, 'memo');
        expect(result).toEqual({ id: 'payment-hash', feeSats: FEE });
    });

    it('quotes the fee and checks the balance against the entered amount', async () => {
        const invoice = invoiceFor(ENTERED + 44);
        // Enough for the entered amount and its fee, not for the invoice's larger one.
        mockFetchArkBalance.mockResolvedValue({ spendableSats: ENTERED + FEE });

        await arkSwapProvider.payInvoice(invoice, ENTERED);

        expect(mockEstimateArkSendFee).toHaveBeenCalledWith({ kind: 'ln-invoice', value: invoice }, ENTERED);
        expect(mockExecuteArkSend).toHaveBeenCalledWith({ kind: 'ln-invoice', value: invoice }, ENTERED, undefined);
    });

    it('sends nothing when the balance cannot cover the entered amount and its fee', async () => {
        mockFetchArkBalance.mockResolvedValue({ spendableSats: ENTERED + FEE - 1 });

        await expect(arkSwapProvider.payInvoice(invoiceFor(ENTERED), ENTERED)).rejects.toThrow(/^Not enough Ark balance/);

        expect(mockExecuteArkSend).not.toHaveBeenCalled();
    });
});
