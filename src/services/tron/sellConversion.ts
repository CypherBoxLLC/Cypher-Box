/**
 * Selling bitcoin for USDT on Tron, from one of the app's own vaults.
 *
 * The mirror of conversion.ts, and deliberately much smaller, because the two
 * directions are not symmetrical:
 *
 *   - Buying, the deposit is USDT on Tron. That transfer costs energy this
 *     wallet does not hold, so our backend pays it, and it only does so for a
 *     quote it booked from the address that quote refunds to. Hence all the
 *     readiness checking in conversion.ts.
 *   - Selling, the deposit is bitcoin on chain. The vault pays its own miner
 *     fee out of the coins the user picked, through the app's existing vault
 *     send. Nothing is sponsored, so there is nothing to check with the
 *     backend beyond the quote itself.
 *
 * What this returns is an address and an exact amount. Building, signing and
 * broadcasting the transaction that pays it is the vault send's job, not this
 * module's: that path already selects capsules, prices the miner fee, routes
 * change and broadcasts, and it is not worth a second implementation.
 *
 * Nothing here logs.
 */

import BigNumber from 'bignumber.js';
import bolt11 from 'bolt11';

import type { ChainAsset, ChainSwapOrder, ChainSwapQuote } from '../chainSwap';
import { ChainSwapError, JurisdictionBlockedError, asset, requireChainSwapProvider } from '../chainSwap';

/** What this sells, and what it sells it for. */
export const ONCHAIN_BTC_DEPOSIT: ChainAsset = asset('btc', 'bitcoin');
/**
 * The same bitcoin, deposited over Lightning.
 *
 * Flashnet's limits route offers lightning:BTC to tron:USDT (read 2026-12-11:
 * exact_in, 1,200 sats up, about $114k notional at most), and its quote then
 * carries a BOLT11 invoice as the deposit address. A quote on this route needs
 * a Lightning refund target, not a bitcoin address: see sellSource.ts.
 */
export const LIGHTNING_BTC_DEPOSIT: ChainAsset = asset('btc', 'lightning');
export const USDT_TRON_SETTLE: ChainAsset = asset('usdt', 'tron');

const isLightning = (deposit: ChainAsset): boolean => deposit.network === 'lightning';

/** Whole sats of a decimal bitcoin amount; refuses a fraction of a sat. */
export function satsOfBitcoin(amountBtc: string): number {
    const sats = new BigNumber(amountBtc).shiftedBy(8);
    if (!sats.isFinite() || !sats.isInteger() || sats.isLessThan(0)) {
        throw new ChainSwapError('A bitcoin amount must be a whole number of sats');
    }
    return sats.toNumber();
}

/**
 * The sats a BOLT11 invoice asks for, or null for an amountless one.
 *
 * Throws when the string is not an invoice at all.
 */
export function invoiceSats(invoice: string): number | null {
    const decoded = bolt11.decode(invoice);
    if (decoded.satoshis !== null && decoded.satoshis !== undefined) {
        return decoded.satoshis;
    }
    if (decoded.millisatoshis) {
        return new BigNumber(decoded.millisatoshis).dividedBy(1000).integerValue(BigNumber.ROUND_CEIL).toNumber();
    }
    return null;
}

/**
 * Time to get a transaction built and broadcast before the price lapses.
 *
 * A quote holds for about two minutes. Unlike a USDT deposit, which this app
 * signs and posts in one step, a vault send takes the user through capsule
 * selection and a fee choice first, so the margin is wider.
 */
export const SALE_BROADCAST_MARGIN_MS = 90_000;

export type BitcoinSaleRequest = {
    /** Exact bitcoin to sell, as a decimal string. */
    readonly amountBtc: string;
    /** Where the USDT arrives: this wallet's own Tron address. */
    readonly settleAddress: string;
    /**
     * Where the bitcoin goes back if the swap fails.
     *
     * An address on the vault the coins are leaving, so a refund lands back
     * where it came from. On an on-chain deposit that is a bitcoin address of
     * the vault. On a Lightning deposit Flashnet wants a Lightning refund
     * target instead (a Lightning address, read 2026-12-11), which is why the
     * Bark Vault deposits on chain unless one is supplied: see sellSource.ts.
     */
    readonly refundAddress: string;
    /** How the bitcoin is deposited. Absent means on chain. */
    readonly deposit?: ChainAsset;
};

export type PreparedBitcoinSale = {
    readonly quote: ChainSwapQuote;
    /** The order to follow once the deposit is broadcast. */
    readonly order: ChainSwapOrder;
    /** How the bitcoin is deposited: on chain, or over Lightning. */
    readonly deposit: ChainAsset;
    /** What the vault must pay: a bitcoin address, or a BOLT11 invoice over Lightning. */
    readonly depositAddress: string;
    /** Exactly what it must pay, as a decimal string of bitcoin. */
    readonly depositAmount: string;
    /** The same, in whole sats, which is the unit the vaults send in. */
    readonly depositSats: number;
    /** What arrives, in USDT, as the quote states it. */
    readonly settleAmount: string;
    /**
     * Broadcast before this or the price may be restated.
     *
     * Flashnet keeps the deposit address, so a late deposit is not lost, but
     * what it settles at is then out of the quote's hands. The screen says so
     * rather than pretending the address dies with the clock.
     */
    readonly broadcastBy: Date;
};

/**
 * Book a quote to sell `amountBtc` for USDT on Tron.
 *
 * exact_in: the bitcoin the user sends is what they fixed, and the USDT that
 * arrives is what the quote works out. That is the right way round for a vault
 * send, whose amount the user is choosing in coins.
 *
 * Venue errors pass through as the chainSwap errors.
 */
export async function prepareBitcoinSale(request: BitcoinSaleRequest): Promise<PreparedBitcoinSale> {
    const { amountBtc, settleAddress, refundAddress } = request;
    const deposit = request.deposit ?? ONCHAIN_BTC_DEPOSIT;

    const provider = requireChainSwapProvider('flashnet');
    const permission = await provider.checkPermission();
    if (!permission.allowed) {
        throw new JurisdictionBlockedError('flashnet', permission.reason);
    }

    const quote = await provider.requestQuote(
        deposit,
        USDT_TRON_SETTLE,
        amountBtc,
        { settleAddress, refundAddress },
        'exact_in',
    );
    if (!quote.depositAddress) {
        throw new ChainSwapError('Flashnet returned a quote with nowhere to deposit');
    }
    if (quote.depositMemo) {
        // A bitcoin transaction carries no memo field, so a route that needs
        // one cannot be paid by a vault send.
        throw new ChainSwapError('This conversion needs a deposit memo, which a bitcoin send cannot carry');
    }
    const depositSats = satsOfBitcoin(quote.depositAmount);
    if (isLightning(deposit)) {
        // The invoice is what gets paid, so it has to ask for exactly what the
        // quote says. Paying an amountless or mismatched invoice would move a
        // different amount than the one the user confirmed.
        let asked: number | null;
        try {
            asked = invoiceSats(quote.depositAddress);
        } catch {
            throw new ChainSwapError('Flashnet returned a Lightning quote without a readable invoice');
        }
        if (asked !== depositSats) {
            throw new ChainSwapError('Flashnet returned an invoice for a different amount than the quote');
        }
    }

    const order = await provider.createShift(quote, settleAddress, refundAddress);
    return {
        quote,
        order,
        deposit,
        depositAddress: quote.depositAddress,
        depositAmount: quote.depositAmount,
        depositSats,
        settleAmount: quote.settleAmount,
        broadcastBy: new Date(quote.expiresAt.getTime() - SALE_BROADCAST_MARGIN_MS),
    };
}
