/**
 * Releasing the Bark Vault's on-chain fee reserve.
 *
 * The release used to budget a fixed 150 vB. One deposit is ~110 vB, two are
 * ~178 vB, so a reserve topped up even once could never be released: BDK
 * refused with "Insufficient funds: X BTC available of Y BTC needed". The fee
 * is now sized from the
 * deposits the release spends, BDK's own refusal is retried once when the gap
 * is smaller than the fee shown, and no release runs during an exit or while a
 * deposit is still confirming.
 *
 * The send double below prices the transaction the way BDK's coin selection
 * does (41 vB for the transaction with one P2WPKH output, 68 vB per P2WPKH
 * input, every deposit spent) and refuses with BDK's exact text when the amount
 * plus that fee exceeds what the wallet holds.
 */

import {
    confirmedDeposits,
    depositsFromUtxos,
    outputBytesForAddress,
    parseInsufficientFunds,
    planReleaseRetry,
    releaseFeeSats,
    releaseVsize,
} from '../../src/services/ark/reserveRelease';
import {
    arkOnchainRecoverBlockedMessage,
    estimateArkOnchainRecover,
    recoverArkOnchainBoard,
} from '../../src/services/ark/recoverOnchainBoard';
import loc from '../../loc';

const HOT_VAULT = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const DUST = 330;

const mockStore: { arkExitInProgress: boolean; arkVtxos: unknown[] } = {
    arkExitInProgress: false,
    arkVtxos: [],
};
const mockBalance = { confirmedSats: 0, pendingSats: 0 };
let mockCachedDeposits: { amountSats: number; confirmed: boolean }[] | null = null;
let mockOpenHandle: { utxos: jest.Mock } | null = null;

type Wallet = { deposits: number[]; inputVb: number };
let mockWallet: Wallet = { deposits: [], inputVb: 68 };
const mockSend = jest.fn();
const mockSync = jest.fn(async () => 0n);

jest.mock('@Cypher/stores/authStore', () => ({ __esModule: true, default: { getState: () => mockStore } }));
jest.mock('../../src/services/ark/config', () => ({
    __esModule: true,
    ARK_VTXO_DUST_SATS: 330,
    ESPLORA_URL: 'https://esplora.invalid/api',
}));
jest.mock('../../src/services/ark/walletHandle', () => ({
    __esModule: true,
    ensureArkOnchainHandle: jest.fn(async () => ({ sync: mockSync, send: mockSend })),
    getArkOnchainHandle: () => mockOpenHandle,
    getLastOnchainBalanceSats: () => mockBalance,
    getLastOnchainDeposits: () => mockCachedDeposits,
}));

/** "0.00041800 BTC", the way bitcoin's Amount prints in BDK's error. */
const btcText = (sats: number) => `${Math.floor(sats / 1e8)}.${String(sats % 1e8).padStart(8, '0')} BTC`;

/** BDK's coin selection, simplified to "every deposit is spent". */
function bdkSend(_addr: string, amount: bigint, rate: bigint): Promise<string> {
    const r = Number(rate);
    const available = mockWallet.deposits.reduce((a, b) => a + b, 0);
    const fee = r * (41 + mockWallet.inputVb * mockWallet.deposits.length);
    const needed = Number(amount) + fee;
    if (needed > available) {
        return Promise.reject(
            new Error(`Failed to create transaction: Insufficient funds: ${btcText(available)} available of ${btcText(needed)} needed`),
        );
    }
    return Promise.resolve(`txid-${Number(amount)}`);
}

function setWallet(deposits: number[], opts: { inputVb?: number; rate?: number } = {}) {
    mockWallet = { deposits, inputVb: opts.inputVb ?? 68 };
    const total = deposits.reduce((a, b) => a + b, 0);
    mockBalance.confirmedSats = total;
    mockBalance.pendingSats = 0;
    mockCachedDeposits = deposits.map((amountSats) => ({ amountSats, confirmed: true }));
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ '6': opts.rate ?? 10 }),
    }));
    return total;
}

beforeEach(() => {
    mockStore.arkExitInProgress = false;
    mockStore.arkVtxos = [];
    mockOpenHandle = null;
    mockSend.mockReset();
    mockSend.mockImplementation(bdkSend);
    mockSync.mockClear();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('fee sizing', () => {
    test('one, two and five deposits to a Hot Vault address', () => {
        expect(releaseVsize(1, HOT_VAULT)).toBe(110);
        expect(releaseVsize(2, HOT_VAULT)).toBe(178);
        expect(releaseVsize(5, HOT_VAULT)).toBe(383);
    });

    test('two deposits never fit the old fixed 150 vB budget', () => {
        for (const rate of [1, 10, 50]) {
            expect(releaseFeeSats(2, rate, HOT_VAULT)).toBeGreaterThan(rate * 150);
        }
    });

    test.each([1, 10, 50])('at %i sat/vB the fee covers BDK and leaves no change', (rate) => {
        for (const n of [1, 2, 5]) {
            const ours = releaseFeeSats(n, rate, HOT_VAULT);
            const bdk = rate * (41 + 68 * n);
            expect(ours).toBe(rate * releaseVsize(n, HOT_VAULT));
            expect(ours).toBeGreaterThanOrEqual(bdk);
            // Slack below a change output's cost plus dust: BDK folds it into
            // the fee, so the fee shown is the fee paid.
            expect(ours - bdk).toBeLessThan(31 * rate + 294);
        }
    });

    test('output size follows the destination type', () => {
        expect(outputBytesForAddress(undefined)).toBe(31);
        expect(outputBytesForAddress(HOT_VAULT)).toBe(31);
        expect(outputBytesForAddress(HOT_VAULT.toUpperCase())).toBe(31);
        expect(outputBytesForAddress('bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3')).toBe(43);
        expect(outputBytesForAddress('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297')).toBe(43);
        expect(outputBytesForAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy')).toBe(32);
        expect(outputBytesForAddress('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2')).toBe(34);
        expect(outputBytesForAddress('something-else')).toBe(43);
    });

    test('a bad count or rate still yields a positive fee', () => {
        expect(releaseFeeSats(0, 0)).toBe(110);
        expect(releaseFeeSats(NaN, 2.2)).toBe(330);
    });
});

describe('BDK refusal parsing', () => {
    test('BDK\'s own wording, amounts in BTC', () => {
        expect(
            parseInsufficientFunds('Insufficient funds: 0.00041800 BTC available of 0.00041997 BTC needed'),
        ).toEqual({ availableSats: 41_800, neededSats: 41_997 });
    });

    test('wrapped in a longer message, whole bitcoins, and sats', () => {
        expect(
            parseInsufficientFunds('Failed to create tx: insufficient funds: 1.5 BTC available of 2.00000001 BTC needed'),
        ).toEqual({ availableSats: 150_000_000, neededSats: 200_000_001 });
        expect(parseInsufficientFunds('Insufficient funds: 1200 sat available of 1300 sats needed')).toEqual({
            availableSats: 1_200,
            neededSats: 1_300,
        });
    });

    test('anything else is not a refusal it can size', () => {
        expect(parseInsufficientFunds('Insufficient funds for exit CPFP: needed 10 available 5')).toBeNull();
        expect(parseInsufficientFunds('Insufficient funds: 0.000000001 BTC available of 1 BTC needed')).toBeNull();
        expect(parseInsufficientFunds('error sending request')).toBeNull();
        expect(parseInsufficientFunds('')).toBeNull();
    });
});

describe('retry plan', () => {
    const base = { amountSats: 20_000, shownFeeSats: 1_780, dustSats: DUST };

    test('a gap smaller than the fee shown is removed once', () => {
        expect(planReleaseRetry({ ...base, availableSats: 21_780, neededSats: 21_830 })).toEqual({
            retry: true,
            amountSats: 19_950,
            gapSats: 50,
        });
    });

    test('a gap larger than the fee shown stops', () => {
        expect(planReleaseRetry({ ...base, availableSats: 10_000, neededSats: 21_780 })).toEqual({
            retry: false,
            reason: 'gap-too-large',
        });
    });

    test('a retry that would leave dust stops', () => {
        expect(
            planReleaseRetry({ amountSats: 600, shownFeeSats: 1_100, dustSats: DUST, availableSats: 1_000, neededSats: 1_400 }),
        ).toEqual({ retry: false, reason: 'too-small' });
    });

    test('no gap is not retried', () => {
        expect(planReleaseRetry({ ...base, availableSats: 21_780, neededSats: 21_780 })).toEqual({
            retry: false,
            reason: 'no-gap',
        });
    });
});

describe('deposits from utxos()', () => {
    test('only the wallet\'s own outputs count, confirmed or not', () => {
        const deposits = depositsFromUtxos([
            { tag: 'Local', inner: { outpoint: {}, amountSats: 10_000n, confirmationHeight: 900_000 } },
            { tag: 'Local', inner: { outpoint: {}, amountSats: 4_000n } },
            { tag: 'Exit', inner: { vtxoId: 'x', amountSats: 50_000n, height: 900_001 } },
            { tag: 'Local', inner: { amountSats: 0n, confirmationHeight: 1 } },
            null,
            'junk',
        ]);
        expect(deposits).toEqual([
            { amountSats: 10_000, confirmed: true },
            { amountSats: 4_000, confirmed: false },
        ]);
        expect(confirmedDeposits(deposits)).toEqual({ count: 1, sats: 10_000 });
        expect(depositsFromUtxos(undefined)).toEqual([]);
    });
});

describe('release, one, two and five deposits at 1, 10 and 50 sat/vB', () => {
    const cases: [number, number][] = [];
    for (const n of [1, 2, 5]) for (const rate of [1, 10, 50]) cases.push([n, rate]);

    test.each(cases)('%i deposit(s) at %i sat/vB send everything minus the shown fee', async (n, rate) => {
        const total = setWallet(Array.from({ length: n }, () => 12_000), { rate });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.depositCount).toBe(n);
        expect(est.feeRateSatPerVb).toBe(rate);
        expect(est.feeSats).toBe(rate * releaseVsize(n, HOT_VAULT));
        expect(est.recoverableSats).toBe(total - est.feeSats);
        expect(est.economical).toBe(true);
        expect(est.blocked).toBeNull();

        const res = await recoverArkOnchainBoard(HOT_VAULT, est);
        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(mockSend).toHaveBeenCalledWith(HOT_VAULT, BigInt(total - est.feeSats), BigInt(rate));
        expect(res).toEqual({
            status: 'sent',
            txid: `txid-${total - est.feeSats}`,
            sentSats: total - est.feeSats,
            feeSats: est.feeSats,
            feeRateSatPerVb: rate,
            retried: false,
        });
    });

    test('two deposits that the old 150 vB budget could not release', async () => {
        const total = setWallet([30_000, 11_800], { rate: 7 });
        expect(total).toBe(41_800);
        // The old code sent 41,800 - 7 * 150; BDK wants more than that leaves.
        await expect(bdkSend(HOT_VAULT, BigInt(total - 7 * 150), 7n)).rejects.toThrow(/Insufficient funds/);
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        const res = await recoverArkOnchainBoard(HOT_VAULT, est);
        expect(res.status).toBe('sent');
        expect(mockSend).toHaveBeenCalledTimes(1);
    });
});

describe('retry on BDK\'s "available of needed"', () => {
    test('a BDK that prices inputs heavier is retried once with the gap removed', async () => {
        const total = setWallet([10_000, 10_000, 10_000, 10_000, 10_000], { rate: 10, inputVb: 69 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        const first = total - est.feeSats;
        const gap = 10 * (41 + 69 * 5) - est.feeSats;
        expect(gap).toBeGreaterThan(0);

        const res = await recoverArkOnchainBoard(HOT_VAULT, est);
        expect(mockSend).toHaveBeenCalledTimes(2);
        expect(mockSend.mock.calls[0][1]).toBe(BigInt(first));
        expect(mockSend.mock.calls[1][1]).toBe(BigInt(first - gap));
        expect(res).toMatchObject({ status: 'sent', sentSats: first - gap, feeSats: est.feeSats + gap, retried: true });
    });

    test('a wallet holding less than shown stops with plain words, not BDK\'s', async () => {
        const total = setWallet([10_000, 10_000], { rate: 10 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        mockWallet.deposits = [10_000]; // one deposit left between dialog and send
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(
            loc.cypherbox.services.ark_recover.fee_changed,
        );
        expect(mockSend).toHaveBeenCalledTimes(1);
    });

    test('a second refusal stops too', async () => {
        const total = setWallet([10_000, 10_000], { rate: 10 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        mockSend.mockImplementation(async () => {
            throw new Error('Insufficient funds: 0.00020000 BTC available of 0.00020050 BTC needed');
        });
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(
            loc.cypherbox.services.ark_recover.fee_changed,
        );
        expect(mockSend).toHaveBeenCalledTimes(2);
    });

    test('a dropped connection is not retried and keeps its "may have gone through" flag', async () => {
        const total = setWallet([10_000, 10_000], { rate: 10 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        mockSend.mockImplementation(async () => {
            throw new Error('error sending request for url');
        });
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toMatchObject({ arkSendIndeterminate: true });
        expect(mockSend).toHaveBeenCalledTimes(1);
    });
});

describe('too small to release', () => {
    test('a deposit the fee would eat is not economical and is never sent', async () => {
        const total = setWallet([600], { rate: 10 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.feeSats).toBe(1_100);
        expect(est.recoverableSats).toBe(0);
        expect(est.economical).toBe(false);
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(loc.cypherbox.services.ark_recover.too_small);
        expect(mockSend).not.toHaveBeenCalled();
    });

    test('nothing held is already cleared', async () => {
        setWallet([], { rate: 10 });
        const est = await estimateArkOnchainRecover(0, HOT_VAULT);
        expect(est.depositCount).toBe(0);
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).resolves.toEqual({ status: 'already-cleared' });
        expect(mockSend).not.toHaveBeenCalled();
    });
});

describe('when a release must wait', () => {
    test('during the user\'s own exit', async () => {
        const total = setWallet([10_000], { rate: 10 });
        mockStore.arkExitInProgress = true;
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.blocked).toBe('exit-running');
        expect(arkOnchainRecoverBlockedMessage(est)).toBe(loc.cypherbox.services.ark_recover.exit_running);
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(
            loc.cypherbox.services.ark_recover.exit_running,
        );
        expect(mockSend).not.toHaveBeenCalled();
    });

    test('during an exit bark started, which leaves the exit flag down', async () => {
        const total = setWallet([10_000], { rate: 10 });
        mockStore.arkVtxos = [{ id: 'abc:0', exiting: true, exitForced: true }];
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.blocked).toBe('exit-running');
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(
            loc.cypherbox.services.ark_recover.exit_running,
        );
        expect(mockSend).not.toHaveBeenCalled();
    });

    test('an exit that starts while the dialog is open still stops the send', async () => {
        const total = setWallet([10_000], { rate: 10 });
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.blocked).toBeNull();
        mockStore.arkExitInProgress = true;
        await expect(recoverArkOnchainBoard(HOT_VAULT, est)).rejects.toThrow(
            loc.cypherbox.services.ark_recover.exit_running,
        );
        expect(mockSend).not.toHaveBeenCalled();
    });

    test('while a deposit is still confirming', async () => {
        const total = setWallet([10_000], { rate: 10 });
        mockBalance.pendingSats = 5_000;
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.blocked).toBe('confirming');
        expect(est.confirmingSats).toBe(5_000);
        expect(arkOnchainRecoverBlockedMessage(est)).toBe(
            String(loc.formatString(loc.cypherbox.services.ark_recover.wait_confirming, { sats: (5_000).toLocaleString() })),
        );
    });
});

describe('deposit count when the cached list is out of step', () => {
    test('reads the already-open handle', async () => {
        const total = setWallet([10_000, 10_000, 10_000], { rate: 10 });
        mockCachedDeposits = null;
        mockOpenHandle = {
            utxos: jest.fn(async () =>
                [10_000n, 10_000n, 10_000n].map((amountSats) => ({ tag: 'Local', inner: { amountSats, confirmationHeight: 1 } })),
            ),
        };
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.depositCount).toBe(3);
    });

    test('with nothing to read, assumes one and lets the retry cover the next', async () => {
        const total = setWallet([10_000, 10_000], { rate: 10 });
        mockCachedDeposits = [{ amountSats: 999, confirmed: true }];
        const est = await estimateArkOnchainRecover(total, HOT_VAULT);
        expect(est.depositCount).toBe(1);
        const res = await recoverArkOnchainBoard(HOT_VAULT, est);
        expect(res).toMatchObject({ status: 'sent', retried: true });
        expect(mockSend).toHaveBeenCalledTimes(2);
    });
});
