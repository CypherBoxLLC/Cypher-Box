/**
 * A Lightning swap pays an invoice the destination rail created for the amount
 * the user entered. The engine decodes that invoice and goes on to pay only
 * when it asks for exactly that amount.
 *
 * The invoices are real BOLT11 strings, signed here with a throwaway key, so
 * the decoder under test is the one the app ships. Only the rails are faked.
 */

import bolt11 from 'bolt11';

import loc from '../../loc';
import { swap } from '../../src/services/lightningSwap/engine';
import { decodeInvoiceMsat, invoiceAsksExactly } from '../../src/services/lightningSwap/invoiceAmount';
import {
    InvoiceCreationFailedError,
    LightningSwapError,
    type LightningSwapProviderId,
} from '../../src/services/lightningSwap/types';

type FakeRail = {
    id: LightningSwapProviderId;
    displayName: string;
    isAvailable: () => boolean;
    createInvoice: jest.Mock;
    payInvoice: jest.Mock;
    confirmReceived: jest.Mock;
};

const mockRails: Partial<Record<LightningSwapProviderId, FakeRail>> = {};

// The registry exports a function named `require`, which shadows the module
// loader once ts-jest compiles it to CommonJS, so the engine gets this one.
jest.mock('../../src/services/lightningSwap/registry', () => ({
    __esModule: true,
    require: (id: LightningSwapProviderId) => {
        const rail = mockRails[id];
        if (!rail) throw new Error(`no fake rail for ${id}`);
        return rail;
    },
}));

/** Not a wallet key. It only has to produce a signature the decoder accepts. */
const THROWAWAY_KEY = '01'.repeat(32);

/** A signed mainnet invoice for the given amount, or for no amount at all. */
function invoiceFor(amount: { sats: number } | { msat: string } | null): string {
    const data: Record<string, unknown> = {
        timestamp: 1_700_000_000,
        tags: [
            { tagName: 'payment_hash', data: `${'00'.repeat(31)}01` },
            { tagName: 'payment_secret', data: '11'.repeat(32) },
            { tagName: 'description', data: 'swap' },
        ],
    };
    if (amount && 'sats' in amount) data.satoshis = amount.sats;
    if (amount && 'msat' in amount) data.millisatoshis = amount.msat;
    const signed = bolt11.sign(bolt11.encode(data as any), THROWAWAY_KEY);
    return signed.paymentRequest as string;
}

const AMOUNT = 53_032;
const HONEST = invoiceFor({ sats: AMOUNT });

/** Invoices the engine must not pay when the user entered AMOUNT sats. */
const REFUSED: [string, string][] = [
    ['a larger amount', invoiceFor({ sats: AMOUNT + 44 })],
    ['a smaller amount', invoiceFor({ sats: AMOUNT - 1 })],
    ['one millisat more', invoiceFor({ msat: `${AMOUNT}001` })],
    ['one millisat less', invoiceFor({ msat: `${AMOUNT - 1}999` })],
    ['no amount', invoiceFor(null)],
    ['a broken checksum', `${HONEST.slice(0, -3)}qqq`],
    ['text that is not an invoice', 'not an invoice'],
];

const RAIL_IDS: LightningSwapProviderId[] = ['ark', 'strike', 'coinos'];
const PAIRS: [LightningSwapProviderId, LightningSwapProviderId][] = RAIL_IDS.flatMap((from) =>
    RAIL_IDS.filter((to) => to !== from).map((to): [LightningSwapProviderId, LightningSwapProviderId] => [from, to]),
);

/** Install three fake rails whose destination side answers with `invoice`. */
function installRails(invoice: string | (() => Promise<string>)) {
    for (const id of RAIL_IDS) {
        mockRails[id] = {
            id,
            displayName: id,
            isAvailable: () => true,
            createInvoice: jest.fn(typeof invoice === 'string' ? async () => invoice : invoice),
            payInvoice: jest.fn(async () => ({ id: `paid-by-${id}` })),
            confirmReceived: jest.fn(async () => false),
        };
    }
}

function expectNothingPaid() {
    for (const id of RAIL_IDS) {
        expect(mockRails[id]!.payInvoice).not.toHaveBeenCalled();
        expect(mockRails[id]!.confirmReceived).not.toHaveBeenCalled();
    }
}

let logSpy: jest.SpyInstance;
beforeEach(() => {
    // The engine logs each step in dev builds; keep the test output readable.
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
    logSpy.mockRestore();
});

describe('decodeInvoiceMsat', () => {
    it('reads the amount in millisats', () => {
        expect(decodeInvoiceMsat(HONEST)).toBe(BigInt(AMOUNT) * BigInt(1000));
        expect(decodeInvoiceMsat(invoiceFor({ msat: '1' }))).toBe(BigInt(1));
    });

    it('returns null for an invoice with no amount', () => {
        expect(decodeInvoiceMsat(invoiceFor(null))).toBeNull();
    });

    it('returns null for anything it cannot decode', () => {
        for (const text of ['', 'lnbc1', 'not an invoice', `${HONEST.slice(0, -3)}qqq`, `lightning:${HONEST}`]) {
            expect(decodeInvoiceMsat(text)).toBeNull();
        }
    });
});

describe('invoiceAsksExactly', () => {
    it('accepts an invoice for exactly the amount, in either letter case', () => {
        expect(invoiceAsksExactly(HONEST, AMOUNT)).toBe(true);
        expect(invoiceAsksExactly(HONEST.toUpperCase(), AMOUNT)).toBe(true);
    });

    it.each(REFUSED)('refuses an invoice with %s', (_what, invoice) => {
        expect(invoiceAsksExactly(invoice, AMOUNT)).toBe(false);
    });

    it('refuses an amount that is not a whole, positive number of sats', () => {
        // 1234.5 sats is 1,234,500 millisats, and this invoice asks for exactly that.
        expect(invoiceAsksExactly(invoiceFor({ msat: '1234500' }), 1234.5)).toBe(false);
        for (const amount of [0, -AMOUNT, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(invoiceAsksExactly(HONEST, amount)).toBe(false);
        }
    });
});

describe('swap', () => {
    describe.each(PAIRS)('%s to %s', (from, to) => {
        it('pays an invoice that asks for the entered amount', async () => {
            installRails(HONEST);

            const result = await swap(from, to, AMOUNT, { memo: 'memo' });

            expect(result).toEqual({ id: `paid-by-${from}` });
            expect(mockRails[to]!.createInvoice).toHaveBeenCalledTimes(1);
            expect(mockRails[to]!.createInvoice).toHaveBeenCalledWith(AMOUNT, 'memo', from);
            expect(mockRails[from]!.payInvoice).toHaveBeenCalledTimes(1);
            expect(mockRails[from]!.payInvoice).toHaveBeenCalledWith(HONEST, AMOUNT, 'memo');
            expect(mockRails[to]!.payInvoice).not.toHaveBeenCalled();
        });

        it.each(REFUSED)('does not pay an invoice with %s', async (_what, invoice) => {
            installRails(invoice);

            const failure = await swap(from, to, AMOUNT).catch((e) => e);

            expect(failure).toBeInstanceOf(InvoiceCreationFailedError);
            expect(failure.message).toContain(to);
            expect((failure.cause as Error).message).toBe(loc.cypherbox.services.lightning_swap.invoice_amount_mismatch);
            expectNothingPaid();
        });
    });

    it.each([1234.57, 0.4, 0, -AMOUNT, Number.NaN])('asks nobody for an invoice when the amount is %p', async (amount) => {
        installRails(HONEST);

        const failure = await swap('ark', 'strike', amount).catch((e) => e);

        expect(failure).toBeInstanceOf(LightningSwapError);
        expect(failure).not.toBeInstanceOf(InvoiceCreationFailedError);
        for (const id of RAIL_IDS) expect(mockRails[id]!.createInvoice).not.toHaveBeenCalled();
        expectNothingPaid();
    });

    it('still reports a destination that fails to create an invoice', async () => {
        const reason = new Error('rail is down');
        installRails(async () => {
            throw reason;
        });

        const failure = await swap('strike', 'coinos', AMOUNT).catch((e) => e);

        expect(failure).toBeInstanceOf(InvoiceCreationFailedError);
        expect(failure.cause).toBe(reason);
        expectNothingPaid();
    });

    it('still reports a destination that returns an empty invoice', async () => {
        installRails('');

        const failure = await swap('coinos', 'ark', AMOUNT).catch((e) => e);

        expect(failure).toBeInstanceOf(InvoiceCreationFailedError);
        expectNothingPaid();
    });

    it('writes nothing to the console outside a dev build when it refuses an invoice', async () => {
        const runtime = globalThis as unknown as { __DEV__: boolean };
        const wasDev = runtime.__DEV__;
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        runtime.__DEV__ = false;
        try {
            installRails(invoiceFor({ sats: AMOUNT + 44 }));
            await swap('ark', 'coinos', AMOUNT).catch(() => undefined);

            expect(logSpy).not.toHaveBeenCalled();
            expect(warnSpy).not.toHaveBeenCalled();
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            runtime.__DEV__ = wasDev;
            warnSpy.mockRestore();
            errorSpy.mockRestore();
        }
    });
});
