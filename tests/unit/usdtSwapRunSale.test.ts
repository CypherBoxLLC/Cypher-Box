/**
 * Running a sale of bitcoin from the Bark Vault through the swap runner:
 * record, pay through the Ark send, follow, and pick up after a restart.
 *
 * What this protects:
 *   - The sale is written down, marked as one, before the vault is asked to
 *     pay, and no second swap starts while it is under way.
 *   - A send that returned puts the swap on the order with the send's id as
 *     the deposit id, so Flashnet's silence can surface as a stall.
 *   - A send the Ark module settled as failed is shown as not sent, with its
 *     message; one it flagged indeterminate is shown as unconfirmed and keeps
 *     the runner closed to new swaps.
 *   - After a restart with the send id on record the order is followed. With
 *     no send id Flashnet is asked once: a deposit it has seen is followed,
 *     silence inside the grace stays unconfirmed, silence past it is not sent.
 *   - The history entry for a finished sale says USDT arrived on Tron.
 *
 * The store is a plain object and every call is scripted.
 */

import type { ChainSwapOrder, ChainSwapPollResult, ChainSwapQuote } from '../../src/services/chainSwap';
import { LIGHTNING_BTC_DEPOSIT, ONCHAIN_BTC_DEPOSIT, type PreparedBitcoinSale, USDT_TRON_SETTLE } from '../../src/services/tron/sellConversion';
import {
    SALE_NOT_SEEN_GRACE_MS,
    createUsdtSwapRunner,
    toStoredOrder,
    type UsdtSaleStart,
    type UsdtSwapRecord,
    type UsdtVaultSaleStart,
    type UsdtSwapRecordStore,
    type UsdtSwapRunnerDeps,
} from '../../src/services/tron/swapRun';

const T0 = 1797000000000;
const TRON_ADDRESS = 'TNrDPeCdW8CFQqkM6uJxT381MhJyusgaJq';
const ARK_REFUND = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const DEPOSIT_ADDRESS = 'bc1qdeposit0000000000000000000000000000000';

const quote: ChainSwapQuote = {
    id: 'q_sale_0001',
    depositAsset: ONCHAIN_BTC_DEPOSIT,
    settleAsset: USDT_TRON_SETTLE,
    depositAmount: '0.0002',
    settleAmount: '7.87',
    expiresAt: new Date(T0 + 120_000),
    settleAmountIsFirm: false,
    minSettleAmount: null,
    depositAddress: DEPOSIT_ADDRESS,
    allInCostFraction: null,
};

const order: ChainSwapOrder = {
    id: quote.id,
    status: 'awaiting_deposit',
    depositAddress: DEPOSIT_ADDRESS,
    depositAsset: ONCHAIN_BTC_DEPOSIT,
    settleAsset: USDT_TRON_SETTLE,
    depositAmount: '0.0002',
    settleAmount: '7.87',
    settleAddress: TRON_ADDRESS,
    refundAddress: ARK_REFUND,
    createdAt: new Date(T0),
    expiresAt: new Date(T0 + 120_000),
    statusChangedAt: new Date(T0),
};

const prepared: PreparedBitcoinSale = {
    quote,
    order,
    deposit: ONCHAIN_BTC_DEPOSIT,
    depositAddress: DEPOSIT_ADDRESS,
    depositAmount: '0.0002',
    depositSats: 20000,
    settleAmount: '7.87',
    broadcastBy: new Date(T0 + 30_000),
};

const startInput = (over: Partial<UsdtSaleStart> = {}): UsdtSaleStart => ({
    prepared,
    feeSats: 350,
    request: { usdtAmount: '7.87', destination: TRON_ADDRESS },
    ...over,
});

function memoryStore(initial: UsdtSwapRecord | null = null): UsdtSwapRecordStore & { writes: (UsdtSwapRecord | null)[] } {
    let record = initial;
    const writes: (UsdtSwapRecord | null)[] = [];
    return {
        writes,
        get: () => record,
        set: next => {
            record = next;
            writes.push(next);
        },
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((_resolve, _reject) => {
        resolve = _resolve;
        reject = _reject;
    });
    return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function scriptedDeps(over: Partial<UsdtSwapRunnerDeps> = {}): jest.Mocked<UsdtSwapRunnerDeps> {
    let clock = T0;
    return {
        pay: jest.fn(),
        follow: jest.fn(),
        settleTransfer: jest.fn(),
        payArkSale: jest.fn(),
        payStrikeSale: jest.fn(),
        payCoinosSale: jest.fn(),
        readOrder: jest.fn(),
        now: jest.fn(() => (clock += 1000)),
        ...over,
    } as jest.Mocked<UsdtSwapRunnerDeps>;
}

const settled = (o: ChainSwapOrder): ChainSwapPollResult => ({
    order: { ...o, status: 'settled', settleTxId: 'tron-tx-hash' },
    stall: 'none',
});

const PAID = { kind: 'onchain' as const, id: 'ark-txid-1', netAmountSats: 20000, feeSats: 350 };

/** A sale record as the runner writes it once the vault has paid. */
function followingSale(over: Partial<UsdtSwapRecord> = {}): UsdtSwapRecord {
    return {
        id: quote.id,
        phase: 'following',
        startedAtMs: T0,
        updatedAtMs: T0,
        request: { usdtAmount: '7.87', destination: TRON_ADDRESS },
        quote: { depositAmount: '0.0002', settleAmount: '7.87', settleAmountIsFirm: false, minSettleAmount: null },
        order: { ...toStoredOrder(order), depositTxId: PAID.id },
        transfers: [],
        stall: 'none',
        sale: { source: 'ark', rail: 'onchain', depositSats: 20000, amountBtc: '0.0002', feeSats: 350, sendId: PAID.id },
        ...over,
    };
}

describe('starting a sale', () => {
    it('records the sale, marked as one, before the vault is asked to pay', () => {
        const store = memoryStore();
        const pay = deferred<typeof PAID>();
        const deps = scriptedDeps({ payArkSale: jest.fn(() => pay.promise) });
        const runner = createUsdtSwapRunner(store, deps);

        runner.startSale(startInput());

        const record = store.get()!;
        expect(record.phase).toBe('sending');
        expect(record.sale).toEqual({
            source: 'ark',
            rail: 'onchain',
            depositSats: 20000,
            amountBtc: '0.0002',
            feeSats: 350,
            sendId: null,
        });
        // The reverse of a deposit: bitcoin in, USDT out.
        expect(record.quote.depositAmount).toBe('0.0002');
        expect(record.quote.settleAmount).toBe('7.87');
        expect(store.writes.length).toBe(1);
        expect(deps.payArkSale).toHaveBeenCalledWith(prepared);
        expect(runner.canStart()).toBe(false);
    });

    it('records the Lightning rail when the quote was over Lightning', () => {
        const store = memoryStore();
        const deps = scriptedDeps({ payArkSale: jest.fn(() => new Promise(() => undefined)) });
        createUsdtSwapRunner(store, deps).startSale(
            startInput({ prepared: { ...prepared, deposit: LIGHTNING_BTC_DEPOSIT, depositAddress: 'lnbc200u1...' } }),
        );
        expect(store.get()!.sale!.rail).toBe('lightning');
    });

    it('refuses a sale while another swap is under way', () => {
        const store = memoryStore(followingSale());
        const runner = createUsdtSwapRunner(store, scriptedDeps({ follow: jest.fn(() => new Promise(() => undefined)) }));
        expect(() => runner.startSale(startInput())).toThrow(/already under way/);
    });

    it('follows the order once the vault has paid, with the send id as the deposit id', async () => {
        const store = memoryStore();
        const follow = deferred<ChainSwapPollResult>();
        const deps = scriptedDeps({
            payArkSale: jest.fn().mockResolvedValue(PAID),
            follow: jest.fn(() => follow.promise),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(startInput());
        await flush();

        const record = store.get()!;
        expect(record.phase).toBe('following');
        expect(record.order.depositTxId).toBe(PAID.id);
        expect(record.sale!.sendId).toBe(PAID.id);
        expect(record.sale!.feeSats).toBe(350);
        expect(deps.follow).toHaveBeenCalledTimes(1);
        // The stall clock starts at the payment, not at the quote.
        expect(record.order.statusChangedAtMs).toBeGreaterThan(T0);

        follow.resolve(settled(order));
        await flush();
        expect(store.get()!.phase).toBe('finished');
        expect(store.get()!.order.status).toBe('settled');
        expect(runner.canStart()).toBe(true);
    });

    it('shows a send the Ark module failed as not sent, with its message, and reopens the runner', async () => {
        const store = memoryStore();
        const deps = scriptedDeps({
            payArkSale: jest.fn().mockRejectedValue(new Error('Lightning payment failed after several attempts and was refunded.')),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(startInput());
        await flush();

        const record = store.get()!;
        expect(record.phase).toBe('not_sent');
        expect(record.sendError).toEqual({
            code: 'ARK_SEND_FAILED',
            message: 'Lightning payment failed after several attempts and was refunded.',
            remedy: 'retry',
        });
        expect(deps.follow).not.toHaveBeenCalled();
        expect(runner.canStart()).toBe(true);
        expect(runner.dismiss()).toBe(true);
    });

    it('shows an indeterminate send as unconfirmed and keeps the runner closed', async () => {
        const store = memoryStore();
        const inFlight = Object.assign(new Error('This payment may still be in flight.'), { arkSendIndeterminate: true });
        const deps = scriptedDeps({ payArkSale: jest.fn().mockRejectedValue(inFlight) });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(startInput());
        await flush();

        const record = store.get()!;
        expect(record.phase).toBe('unconfirmed');
        expect(record.sendError!.code).toBe('ARK_SEND_UNKNOWN');
        expect(record.sendError!.remedy).toBe('check_status');
        expect(record.sendError!.message).toMatch(/in flight/);
        expect(runner.canStart()).toBe(false);
        expect(runner.dismiss()).toBe(false);
    });
});

describe('starting a sale from Strike', () => {
    const strikePrepared: PreparedBitcoinSale = {
        ...prepared,
        deposit: LIGHTNING_BTC_DEPOSIT,
        depositAddress: 'lnbc200u1strikeinvoice',
        order: { ...order, depositAsset: LIGHTNING_BTC_DEPOSIT, depositAddress: 'lnbc200u1strikeinvoice' },
    };
    const strikeStart = (over: Partial<UsdtSaleStart> = {}): UsdtSaleStart =>
        startInput({ source: 'strike', prepared: strikePrepared, feeSats: null, ...over });

    it('records a Strike sale over Lightning and pays it through the Strike rail, not the Ark send', async () => {
        const store = memoryStore();
        const follow = deferred<ChainSwapPollResult>();
        const deps = scriptedDeps({
            payStrikeSale: jest.fn().mockResolvedValue({ id: 'strike-payment-1', feeSats: null }),
            follow: jest.fn(() => follow.promise),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(strikeStart());
        expect(store.get()!.sale).toEqual({
            source: 'strike',
            rail: 'lightning',
            depositSats: 20000,
            amountBtc: '0.0002',
            feeSats: null,
            sendId: null,
        });
        await flush();
        expect(deps.payStrikeSale).toHaveBeenCalledWith(strikePrepared);
        expect(deps.payArkSale).not.toHaveBeenCalled();
        const record = store.get()!;
        expect(record.phase).toBe('following');
        expect(record.sale!.sendId).toBe('strike-payment-1');
        expect(record.order.depositTxId).toBe('strike-payment-1');
    });

    it('shows a Strike refusal as not sent, with its message, and reopens the runner', async () => {
        const store = memoryStore();
        const deps = scriptedDeps({ payStrikeSale: jest.fn().mockRejectedValue(new Error('Strike payment failed')) });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(strikeStart());
        await flush();
        const record = store.get()!;
        expect(record.phase).toBe('not_sent');
        expect(record.sendError).toEqual({ code: 'STRIKE_SEND_FAILED', message: 'Strike payment failed', remedy: 'retry' });
        expect(runner.canStart()).toBe(true);
    });

    it('keeps a payment Strike took but could not confirm as unconfirmed, closed to new swaps', async () => {
        const store = memoryStore();
        const pending = Object.assign(new Error('Strike payment abcd1234 is still settling.'), { name: 'PaymentPendingError' });
        const deps = scriptedDeps({ payStrikeSale: jest.fn().mockRejectedValue(pending) });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(strikeStart());
        await flush();
        const record = store.get()!;
        expect(record.phase).toBe('unconfirmed');
        expect(record.sendError!.code).toBe('STRIKE_SEND_UNKNOWN');
        expect(record.sendError!.remedy).toBe('check_status');
        expect(runner.canStart()).toBe(false);
    });

    it('names the Strike account, not the vault, when Flashnet saw nothing after a restart', async () => {
        const store = memoryStore(
            followingSale({
                phase: 'sending',
                sale: { source: 'strike', rail: 'lightning', depositSats: 20000, amountBtc: '0.0002', feeSats: null, sendId: null },
            }),
        );
        const deps = scriptedDeps({
            readOrder: jest.fn().mockResolvedValue({ order, stall: 'none' }),
            now: jest.fn(() => T0 + 120_000 + SALE_NOT_SEEN_GRACE_MS + 1),
        });
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(store.get()!.phase).toBe('not_sent');
        expect(store.get()!.sendError!.message).toMatch(/Strike account/);
    });
});

describe('starting a sale from CoinOS', () => {
    const coinosPrepared: PreparedBitcoinSale = {
        ...prepared,
        deposit: LIGHTNING_BTC_DEPOSIT,
        depositAddress: 'lnbc200u1coinosinvoice',
        order: { ...order, depositAsset: LIGHTNING_BTC_DEPOSIT, depositAddress: 'lnbc200u1coinosinvoice' },
    };
    const coinosStart = (over: Partial<UsdtSaleStart> = {}): UsdtSaleStart =>
        startInput({ source: 'coinos', prepared: coinosPrepared, feeSats: null, ...over });

    it('records a CoinOS sale over Lightning and pays it through the CoinOS rail, not Strike or the Ark send', async () => {
        const store = memoryStore();
        const follow = deferred<ChainSwapPollResult>();
        const deps = scriptedDeps({
            payCoinosSale: jest.fn().mockResolvedValue({ id: 'coinos-payment-1', feeSats: null }),
            follow: jest.fn(() => follow.promise),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(coinosStart());
        expect(store.get()!.sale).toEqual({
            source: 'coinos',
            rail: 'lightning',
            depositSats: 20000,
            amountBtc: '0.0002',
            feeSats: null,
            sendId: null,
        });
        await flush();
        expect(deps.payCoinosSale).toHaveBeenCalledWith(coinosPrepared);
        expect(deps.payStrikeSale).not.toHaveBeenCalled();
        expect(deps.payArkSale).not.toHaveBeenCalled();
        const record = store.get()!;
        expect(record.phase).toBe('following');
        expect(record.sale!.sendId).toBe('coinos-payment-1');
        expect(record.order.depositTxId).toBe('coinos-payment-1');
    });

    it('shows a CoinOS refusal as not sent, with its message and its own code, and reopens the runner', async () => {
        const store = memoryStore();
        const deps = scriptedDeps({
            payCoinosSale: jest.fn().mockRejectedValue(new Error('CoinOS could not find a Lightning route to this destination. Try again in a moment.')),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(coinosStart());
        await flush();
        const record = store.get()!;
        expect(record.phase).toBe('not_sent');
        expect(record.sendError).toEqual({
            code: 'COINOS_SEND_FAILED',
            message: 'CoinOS could not find a Lightning route to this destination. Try again in a moment.',
            remedy: 'retry',
        });
        expect(runner.canStart()).toBe(true);
    });

    it('keeps a payment CoinOS took but could not confirm as unconfirmed, closed to new swaps', async () => {
        const store = memoryStore();
        const pending = Object.assign(new Error('Coinos did not confirm the payment in time.'), { name: 'PaymentPendingError' });
        const deps = scriptedDeps({ payCoinosSale: jest.fn().mockRejectedValue(pending) });
        const runner = createUsdtSwapRunner(store, deps);
        runner.startSale(coinosStart());
        await flush();
        const record = store.get()!;
        expect(record.phase).toBe('unconfirmed');
        expect(record.sendError!.code).toBe('COINOS_SEND_UNKNOWN');
        expect(record.sendError!.remedy).toBe('check_status');
        expect(runner.canStart()).toBe(false);
    });

    it('names the CoinOS account, not the vault, when Flashnet saw nothing after a restart', async () => {
        const store = memoryStore(
            followingSale({
                phase: 'sending',
                sale: { source: 'coinos', rail: 'lightning', depositSats: 20000, amountBtc: '0.0002', feeSats: null, sendId: null },
            }),
        );
        const deps = scriptedDeps({
            readOrder: jest.fn().mockResolvedValue({ order, stall: 'none' }),
            now: jest.fn(() => T0 + 120_000 + SALE_NOT_SEEN_GRACE_MS + 1),
        });
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(store.get()!.phase).toBe('not_sent');
        expect(store.get()!.sendError!.message).toMatch(/CoinOS account/);
        expect(store.get()!.sendError!.message).not.toMatch(/Strike|Bark/);
    });
});

describe('resuming a sale after a restart', () => {
    it('follows the order straight away when the send had answered', async () => {
        const store = memoryStore(followingSale({ phase: 'sending' }));
        const deps = scriptedDeps({ follow: jest.fn().mockResolvedValue(settled(order)) });
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(deps.readOrder).not.toHaveBeenCalled();
        expect(deps.follow).toHaveBeenCalledTimes(1);
        expect(store.get()!.phase).toBe('finished');
    });

    it('asks Flashnet once when the send had not answered, and follows a deposit it has seen', async () => {
        const stored = followingSale({ phase: 'sending', order: toStoredOrder(order), sale: { ...followingSale().sale!, sendId: null } });
        const store = memoryStore(stored);
        const seen: ChainSwapPollResult = { order: { ...order, status: 'confirming', depositTxId: 'seen-txid' }, stall: 'none' };
        const deps = scriptedDeps({
            readOrder: jest.fn().mockResolvedValue(seen),
            follow: jest.fn().mockResolvedValue(settled(seen.order)),
        });
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(deps.readOrder).toHaveBeenCalledTimes(1);
        expect(store.writes.map(w => w?.phase)).toEqual(['checking', 'following', 'finished']);
        expect(store.get()!.order.depositTxId).toBe('seen-txid');
    });

    it('stays unconfirmed while Flashnet has seen nothing and the quote plus grace has not lapsed', async () => {
        const stored = followingSale({ phase: 'unconfirmed', order: toStoredOrder(order), sale: { ...followingSale().sale!, sendId: null } });
        const store = memoryStore(stored);
        const deps = scriptedDeps({ readOrder: jest.fn().mockResolvedValue({ order, stall: 'none' }) });
        const runner = createUsdtSwapRunner(store, deps);
        runner.resume();
        await flush();
        expect(store.get()!.phase).toBe('unconfirmed');
        expect(store.get()!.sendError!.remedy).toBe('check_status');
        expect(deps.follow).not.toHaveBeenCalled();
        expect(runner.canStart()).toBe(false);
    });

    it('writes the sale off as not sent once the quote and the grace have lapsed with nothing seen', async () => {
        const stored = followingSale({ phase: 'sending', order: toStoredOrder(order), sale: { ...followingSale().sale!, sendId: null } });
        const store = memoryStore(stored);
        let clock = T0 + 120_000 + SALE_NOT_SEEN_GRACE_MS + 1;
        const deps = scriptedDeps({
            readOrder: jest.fn().mockResolvedValue({ order, stall: 'none' }),
            now: jest.fn(() => (clock += 1)),
        });
        const runner = createUsdtSwapRunner(store, deps);
        runner.resume();
        await flush();
        expect(store.get()!.phase).toBe('not_sent');
        expect(store.get()!.sendError!.code).toBe('NOT_SEEN');
        expect(store.get()!.sendError!.remedy).toBe('retry');
        expect(runner.canStart()).toBe(true);
    });

    it('stays unconfirmed when Flashnet cannot be read', async () => {
        const stored = followingSale({ phase: 'checking', order: toStoredOrder(order), sale: { ...followingSale().sale!, sendId: null } });
        const store = memoryStore(stored);
        const deps = scriptedDeps({ readOrder: jest.fn().mockRejectedValue(new Error('offline')) });
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(store.get()!.phase).toBe('unconfirmed');
    });

    it('leaves a plain deposit swap to the chain check, not to Flashnet', async () => {
        const deposit: UsdtSwapRecord = { ...followingSale({ phase: 'sending' }), sale: undefined, transfers: [] };
        delete (deposit as { sale?: unknown }).sale;
        const store = memoryStore(deposit);
        const deps = scriptedDeps();
        createUsdtSwapRunner(store, deps).resume();
        await flush();
        expect(deps.readOrder).not.toHaveBeenCalled();
        expect(store.get()!.phase).toBe('not_sent');
    });
});

describe('a sale the Hot or Cold Vault paid through its own send', () => {
    const vaultInput = (over: Partial<UsdtVaultSaleStart> = {}): UsdtVaultSaleStart => ({
        prepared,
        source: 'hot',
        txID: 'f'.repeat(64),
        feeSats: 612,
        request: { usdtAmount: '7.87', destination: TRON_ADDRESS },
        ...over,
    });

    it('is written down at following, with the transaction as the deposit id, and followed at once', async () => {
        const store = memoryStore();
        const follow = deferred<ChainSwapPollResult>();
        const deps = scriptedDeps({ follow: jest.fn(() => follow.promise) });
        const runner = createUsdtSwapRunner(store, deps);

        runner.startVaultSale(vaultInput());

        const record = store.get()!;
        expect(record.phase).toBe('following');
        expect(record.order.depositTxId).toBe('f'.repeat(64));
        expect(record.sale).toEqual({
            source: 'hot',
            rail: 'onchain',
            depositSats: 20000,
            amountBtc: '0.0002',
            feeSats: 612,
            sendId: 'f'.repeat(64),
        });
        expect(record.quote.settleAmount).toBe('7.87');
        // Nothing is paid by the runner: the vault already did.
        expect(deps.payArkSale).not.toHaveBeenCalled();
        expect(deps.payStrikeSale).not.toHaveBeenCalled();
        expect(deps.follow).toHaveBeenCalledTimes(1);
        expect(deps.follow.mock.calls[0][0].depositTxId).toBe('f'.repeat(64));
        expect(runner.canStart()).toBe(false);

        follow.resolve(settled(order));
        await flush();
        expect(store.get()!.phase).toBe('finished');
        expect(store.get()!.order.status).toBe('settled');
    });

    it('refuses while another swap is under way', () => {
        const store = memoryStore(followingSale());
        const runner = createUsdtSwapRunner(store, scriptedDeps({ follow: jest.fn(() => new Promise(() => undefined)) }));
        expect(() => runner.startVaultSale(vaultInput({ source: 'cold' }))).toThrow(/already under way/);
    });

    it('is followed again after a restart, since the send id is on record', async () => {
        const store = memoryStore();
        const deps = scriptedDeps({ follow: jest.fn(() => new Promise(() => undefined)) });
        createUsdtSwapRunner(store, deps).startVaultSale(vaultInput({ source: 'cold' }));
        await flush();

        const later = scriptedDeps({ follow: jest.fn(() => new Promise(() => undefined)) });
        createUsdtSwapRunner(memoryStore(store.get()), later).resume();
        await flush();
        expect(later.readOrder).not.toHaveBeenCalled();
        expect(later.follow).toHaveBeenCalledTimes(1);
    });
});

describe('dismissing a sale', () => {
    it('forgets a sale once its deposit is out and only the following would stop', () => {
        const store = memoryStore(followingSale());
        const runner = createUsdtSwapRunner(store, scriptedDeps({ follow: jest.fn(() => new Promise(() => undefined)) }));
        runner.resume();
        expect(runner.dismiss()).toBe(true);
        expect(store.get()).toBeNull();
    });
});
