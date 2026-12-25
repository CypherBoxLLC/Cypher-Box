/**
 * Getting a Lightning invoice from one of the app's own wallets, so a USDT
 * swap can pay the bitcoin into it.
 *
 * CoinOS, the Bark Vault and a Strike account all already implement the app's
 * Lightning rail contract (services/lightningSwap), which is how the buy flow
 * moves bitcoin between them. A USDT swap needs the same one thing from them:
 * an invoice for the bitcoin it is about to deliver. So this reaches for that
 * contract rather than a second way of asking each wallet.
 *
 * The invoice is asked for with no paying rail named, because none pays it:
 * Flashnet does, after the USDT deposit confirms. A rail that sets its own
 * invoice lifetime reads that as an outside payer and gives it an hour.
 *
 * Kept beside the screen rather than in services/tron, so the Tron code does
 * not take a dependency on the Lightning rails to send a stablecoin.
 */

import BigNumber from "bignumber.js";

import { getStrikeProfile } from "@Cypher/api/strikeAPIs";
import type { ChainSwapPair } from "@Cypher/services/chainSwap/types";
import { getLightningSwapProvider } from "@Cypher/services/lightningSwap";
import { strikeReceiveProblem } from "@Cypher/services/lightningSwap/providers/strikeReceive";

import type { SwapWallet } from "./WalletPicker";

/** The picked wallets that receive bitcoin over Lightning. */
export type LightningPayoutWallet = Extract<SwapWallet, 'coinos' | 'ark' | 'strike'>;

export const isLightningPayoutWallet = (wallet: SwapWallet): wallet is LightningPayoutWallet =>
    wallet === 'coinos' || wallet === 'ark' || wallet === 'strike';

/**
 * What a wallet will put on an invoice, checked before any is asked for, so
 * the refusal names the wallet's own bound rather than a failed request.
 *
 * Strike publishes no floor or ceiling for a Lightning receive request: its
 * invoices are written in whole sats, so the one bound is a whole, positive
 * amount, and any ceiling it applies to an account comes back as its own
 * error. Flashnet's limits for the payout are the quote step's to check.
 */
export const PAYOUT_BOUNDS: Readonly<Record<LightningPayoutWallet, { readonly minSats: number; readonly maxSats: number | null }>> = {
    coinos: { minSats: 1, maxSats: null },
    ark: { minSats: 1, maxSats: null },
    strike: { minSats: 1, maxSats: null },
};

/** Why `sats` is not an amount `wallet` would put on an invoice, or null when it is. */
export function payoutBoundProblem(wallet: LightningPayoutWallet, sats: number): string | null {
    if (!Number.isInteger(sats) || sats <= 0) return 'That amount is too small to receive over Lightning.';
    const { minSats, maxSats } = PAYOUT_BOUNDS[wallet];
    const name = getLightningSwapProvider(wallet).displayName;
    if (sats < minSats) return `${name} cannot receive less than ${minSats.toLocaleString('en-US')} sats on one invoice.`;
    if (maxSats !== null && sats > maxSats) return `${name} cannot receive more than ${maxSats.toLocaleString('en-US')} sats on one invoice.`;
    return null;
}

export type SwapPayoutInvoice = {
    readonly bolt11: string;
    /**
     * True when the invoice names no amount, so the swap is quoted exact-in
     * from the user's USDT and the payout is whatever that buys. False when
     * the rail could only write a sized invoice, which the swap then pays
     * exactly, quoted exact-out.
     */
    readonly open: boolean;
};

/** Whether this wallet can write an invoice with the amount left open. */
export function offersOpenInvoice(wallet: LightningPayoutWallet): boolean {
    return typeof getLightningSwapProvider(wallet).createOpenInvoice === 'function';
}

export type LightningPayoutFigures = {
    /** What the USDT buys at the route's rate, in bitcoin. Decimal string. */
    readonly receiveBtc: string;
    /** Whole sats the invoice is written for where the rail sizes it; null for an open invoice. */
    readonly invoiceSats: number | null;
    /** The least that would arrive, whole sats, when the route states it and the invoice is open. */
    readonly atLeastSats: string | null;
    /** The route's smallest deposit in USDT when `usdt` is under it, else null. */
    readonly floorUsdt: string | null;
};

/**
 * The figures the review shows once a Lightning wallet is picked, from the
 * Lightning route's own pricing rather than the card's on-chain one.
 *
 * The two routes differ: measured on 2026-12-25 the Lightning route's floor
 * and rate were not the on-chain route's, and an invoice sized from the
 * on-chain rate asked Flashnet for a payout it refused. So the rate, the
 * payout and the minimum all come from the pair of the route that will be
 * booked. An open invoice shows the route's "at least" where it states one;
 * a sized invoice is written for the whole sats the rate gives.
 */
export function lightningPayoutFigures(pair: ChainSwapPair, usdt: string, open: boolean): LightningPayoutFigures {
    const sent = new BigNumber(usdt);
    const receive = sent.multipliedBy(pair.rate).decimalPlaces(8, BigNumber.ROUND_DOWN);
    const sats = receive.shiftedBy(8).integerValue(BigNumber.ROUND_DOWN);
    const floor = sent.isLessThan(pair.min) ? pair.min : null;
    return {
        receiveBtc: receive.toFixed(),
        invoiceSats: open ? null : sats.toNumber(),
        atLeastSats:
            open && pair.minSettleAmount
                ? new BigNumber(pair.minSettleAmount).shiftedBy(8).integerValue(BigNumber.ROUND_DOWN).toFixed()
                : null,
        floorUsdt: floor,
    };
}

/**
 * A BOLT11 invoice on that wallet for the swap's payout.
 *
 * Open where the rail allows it (Strike), so the user's USDT is the amount
 * and Flashnet quotes exact-in, the route that takes small swaps: measured
 * on 2026-12-25, exact-out on the Lightning route refused payouts under
 * about 31,000 sats while exact-in priced 16.5 USDT. Sized for `sats` where
 * the rail cannot leave the amount open (the Bark Vault's HTLC needs it,
 * CoinOS has not been checked), and the quote then works backwards from it.
 *
 * Throws with a message safe to show. An invoice the rail gives a short expiry
 * is not rejected here: the quote step classifies it and refuses one with less
 * than ten minutes left, which is the same rule a pasted invoice gets.
 */
export async function invoiceForSwapPayout(wallet: LightningPayoutWallet, sats: number): Promise<SwapPayoutInvoice> {
    const provider = getLightningSwapProvider(wallet);
    const open = typeof provider.createOpenInvoice === 'function';
    if (!open) {
        const bound = payoutBoundProblem(wallet, sats);
        if (bound) throw new Error(bound);
    }
    if (!provider.isAvailable()) {
        throw new Error(`${provider.displayName} is not connected right now.`);
    }
    if (wallet === 'strike') {
        // Strike can refuse to receive for an account (a 2026-12-25 phone run
        // hit it), and its profile says so before any invoice is asked for.
        // A profile that cannot be read is not held against the account:
        // the receive request answers for itself.
        const problem = strikeReceiveProblem(await getStrikeProfile().catch(() => null));
        if (problem) throw new Error(problem);
    }
    const bolt11 = open ? await provider.createOpenInvoice!() : await provider.createInvoice(sats, 'Swap USDT to bitcoin');
    if (!bolt11 || typeof bolt11 !== 'string') {
        throw new Error(`${provider.displayName} did not give an invoice to pay into. Try again.`);
    }
    return { bolt11, open };
}
