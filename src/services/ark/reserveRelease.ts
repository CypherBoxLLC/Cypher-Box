/**
 * Pure sizing for releasing the Bark Vault's on-chain fee reserve.
 *
 * Kept free of native imports so it is unit-testable without bark.
 *
 * Why this exists: the release used to budget a fixed 150 vB, which is enough
 * for one deposit (~110 vB) and never enough for two (~178 vB). Every "Add more"
 * lands as its own deposit, so a reserve topped up even once could not be
 * released at any fee rate: BDK refused with "Insufficient funds: X available
 * of Y needed". The SDK (0.28.0) has no drain call and no dry run, but it does
 * list the wallet's deposits (`OnchainWallet.utxos()`), so the fee is sized here
 * from how many deposits the release spends.
 *
 * The weights mirror how BDK prices a transaction during coin selection, so the
 * fee computed here is never below what BDK asks for:
 *   - bark's on-chain wallet is BIP84 (P2WPKH);
 *   - BDK charges each P2WPKH input 272 WU (165 for the empty input, 107 for
 *     the largest signature plus the public key); this budgets 273, one spare
 *     weight unit per input, so a BDK that counts one more byte still fits;
 *   - the transaction itself is 42 WU (version, locktime, counts, segwit
 *     marker), and each output is 4 WU per byte.
 * The slack that leaves is a few sats, far below what a change output would
 * cost, so BDK folds it into the fee and the fee shown is the fee paid. If BDK
 * still asks for more, the caller retries once (see planReleaseRetry).
 */

/** One P2WPKH input, as BDK prices it in coin selection plus one spare WU. */
export const P2WPKH_INPUT_WEIGHT_WU = 273;
/** Version, locktime, input and output counts, segwit marker and flag. */
export const TX_OVERHEAD_WEIGHT_WU = 42;
/** Inputs at or above this need a 3-byte count instead of 1. */
const LARGE_INPUT_COUNT = 253;

/**
 * Serialized size, in bytes, of one output paying `address`. Mainnet only:
 * Cypher Box's Ark wallet never sees another network. Without an address the
 * destination is the Hot Vault, which is native SegWit (P2WPKH). An address
 * this cannot classify is priced as the largest common output, so the fee can
 * only come out high, never short.
 */
export function outputBytesForAddress(address?: string): number {
    const a = (address ?? '').trim().toLowerCase();
    if (!a) return 31;
    if (a.startsWith('bc1q')) return a.length <= 42 ? 31 : 43; // P2WPKH : P2WSH
    if (a.startsWith('bc1p')) return 43; // P2TR
    if (a.startsWith('3')) return 32; // P2SH
    if (a.startsWith('1')) return 34; // P2PKH
    return 43;
}

/** Virtual size of a release spending `depositCount` deposits to one output. */
export function releaseVsize(depositCount: number, destAddress?: string): number {
    const n = Math.max(1, Math.floor(depositCount || 0));
    const weight =
        TX_OVERHEAD_WEIGHT_WU +
        n * P2WPKH_INPUT_WEIGHT_WU +
        4 * outputBytesForAddress(destAddress) +
        (n >= LARGE_INPUT_COUNT ? 8 : 0);
    return Math.ceil(weight / 4);
}

/** Network fee, in sats, of a release spending `depositCount` deposits. */
export function releaseFeeSats(depositCount: number, feeRateSatPerVb: number, destAddress?: string): number {
    const rate = Math.max(1, Math.ceil(feeRateSatPerVb || 0));
    return rate * releaseVsize(depositCount, destAddress);
}

/** One deposit in the on-chain wallet, as the release needs to see it. */
export type ReserveDeposit = { amountSats: number; confirmed: boolean };

/**
 * The wallet's own deposits out of `OnchainWallet.utxos()`. Only the `Local`
 * variant counts: the `Exit` variant is a matured exit output, which bark's
 * exit claim spends, not BDK's `send`. Anything malformed is skipped rather
 * than guessed at.
 */
export function depositsFromUtxos(utxos: unknown): ReserveDeposit[] {
    if (!Array.isArray(utxos)) return [];
    const out: ReserveDeposit[] = [];
    for (const u of utxos) {
        const r = u as { tag?: unknown; inner?: { amountSats?: unknown; confirmationHeight?: unknown } } | null;
        if (!r || r.tag !== 'Local' || !r.inner) continue;
        const raw = r.inner.amountSats;
        const amount = typeof raw === 'bigint' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
        if (!Number.isFinite(amount) || amount <= 0) continue;
        const h = r.inner.confirmationHeight;
        out.push({ amountSats: Math.floor(amount), confirmed: typeof h === 'number' && h > 0 });
    }
    return out;
}

/** Sum and count of the confirmed deposits. */
export function confirmedDeposits(deposits: ReserveDeposit[] | null | undefined): { count: number; sats: number } {
    let count = 0;
    let sats = 0;
    for (const d of deposits ?? []) {
        if (!d.confirmed) continue;
        count += 1;
        sats += d.amountSats;
    }
    return { count, sats };
}

/** Sats in an amount string BDK printed, in BTC (8 decimals) or sats. */
function amountTextToSats(value: string, unit: string): number | null {
    if (/^sats?$/i.test(unit)) {
        return /^\d+$/.test(value) ? Number(value) : null;
    }
    const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(value);
    if (!m) return null;
    return Number(m[1]) * 100_000_000 + Number((m[2] ?? '').padEnd(8, '0'));
}

/**
 * BDK's coin-selection refusal, "Insufficient funds: 0.00041800 BTC available
 * of 0.00041997 BTC needed", as sats. Parsed from the text with string
 * arithmetic, never floats, so the gap is exact. Null for anything else.
 */
export function parseInsufficientFunds(text: string): { availableSats: number; neededSats: number } | null {
    const m = /insufficient funds:\s*([\d.]+)\s*(btc|sats?)\s+available of\s+([\d.]+)\s*(btc|sats?)\s+needed/i.exec(
        text ?? '',
    );
    if (!m) return null;
    const availableSats = amountTextToSats(m[1], m[2]);
    const neededSats = amountTextToSats(m[3], m[4]);
    if (availableSats === null || neededSats === null) return null;
    return { availableSats, neededSats };
}

export type ReleaseRetryPlan =
    | { retry: true; amountSats: number; gapSats: number }
    | { retry: false; reason: 'no-gap' | 'gap-too-large' | 'too-small' };

/**
 * After BDK refuses a release, decide whether one retry is safe.
 *
 * The gap BDK reports is how far its fee came out above ours. Removing it from
 * the amount makes the release exactly fundable. That is only done when the
 * gap is smaller than the fee the user was shown: a larger gap means the
 * wallet holds less than the confirm dialog said, and the honest answer is to
 * stop rather than send something the user did not agree to.
 */
export function planReleaseRetry(input: {
    amountSats: number;
    shownFeeSats: number;
    availableSats: number;
    neededSats: number;
    dustSats: number;
}): ReleaseRetryPlan {
    const gapSats = input.neededSats - input.availableSats;
    if (!(gapSats > 0)) return { retry: false, reason: 'no-gap' };
    if (gapSats > input.shownFeeSats) return { retry: false, reason: 'gap-too-large' };
    const amountSats = input.amountSats - gapSats;
    if (amountSats <= input.dustSats) return { retry: false, reason: 'too-small' };
    return { retry: true, amountSats, gapSats };
}
