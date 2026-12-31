/**
 * Getting a Lightning invoice from one of the app's own wallets, so a USDT
 * swap can pay the bitcoin into it.
 *
 * CoinOS and the Bark Vault already implement the app's Lightning rail
 * contract (services/lightningSwap), which is how the buy flow moves bitcoin
 * between them. A USDT swap needs the same one thing from them: an invoice for
 * the bitcoin it is about to deliver. So this reaches for that contract rather
 * than a second way of asking each wallet.
 *
 * A Strike account is not a destination here, by decision (2026-12-25): a
 * Strike user already buys bitcoin inside Strike for about a hundredth, while
 * this route costs several hundredths at small sizes and still lands the coins
 * with a custodian. The USDT route is for landing bitcoin in self-custody,
 * with CoinOS kept as the custodial Lightning option. Selling from Strike is
 * unchanged.
 *
 * The invoice is asked for with no paying rail named, because none pays it:
 * Flashnet does, after the USDT deposit confirms. A rail that sets its own
 * invoice lifetime reads that as an outside payer and gives it an hour.
 *
 * Kept beside the screen rather than in services/tron, so the Tron code does
 * not take a dependency on the Lightning rails to send a stablecoin.
 */

import BigNumber from "bignumber.js";

import { type TronConversionTerms, getFlashnetPair, getFlashnetPayoutFloor, getTronConversionTerms } from "@Cypher/api/flashnetAPIs";
import type { ChainSwapPair } from "@Cypher/services/chainSwap/types";
import { getLightningSwapProvider } from "@Cypher/services/lightningSwap";
import { USDT_ON_TRON } from "@Cypher/services/tron/conversion";
import { SIZED_PAYOUT_HEADROOM, convertedForSizedPayout, sizedPayoutFloorUsdt } from "@Cypher/services/tron/sizedPayout";
import { LIGHTNING_BTC } from "@Cypher/services/tron/swapDestination";

import type { SwapWallet } from "./WalletPicker";

/** The wallets bought bitcoin can land in: every swap wallet but Strike. */
export type SwapPayoutWallet = Exclude<SwapWallet, 'strike'>;

export const isSwapPayoutWallet = (wallet: SwapWallet): wallet is SwapPayoutWallet => wallet !== 'strike';

/** The picked wallets that receive bitcoin over Lightning. */
export type LightningPayoutWallet = Extract<SwapPayoutWallet, 'coinos' | 'ark'>;

export const isLightningPayoutWallet = (wallet: SwapWallet): wallet is LightningPayoutWallet =>
    wallet === 'coinos' || wallet === 'ark';

/**
 * What a wallet will put on an invoice, checked before any is asked for, so
 * the refusal names the wallet's own bound rather than a failed request.
 *
 * Neither rail publishes a floor or ceiling for an invoice: both write whole
 * sats, so the one bound is a whole, positive amount, and any limit a rail
 * applies comes back as its own error. Flashnet's limits for the payout are
 * the quote step's to check.
 */
export const PAYOUT_BOUNDS: Readonly<Record<LightningPayoutWallet, { readonly minSats: number; readonly maxSats: number | null }>> = {
    coinos: { minSats: 1, maxSats: null },
    ark: { minSats: 1, maxSats: null },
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
    /**
     * What arrives, in bitcoin. Decimal string. For an open invoice, what the
     * USDT buys at the route's rate; for a sized one, the invoice's amount,
     * which the swap then delivers exactly.
     */
    readonly receiveBtc: string;
    /** Whole sats the invoice is written for where the rail sizes it; null for an open invoice. */
    readonly invoiceSats: number | null;
    /** The least that would arrive, whole sats, when the route states it and the invoice is open. */
    readonly atLeastSats: string | null;
    /** The least USDT the route takes for this payout when `usdt` is under it, else null. */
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
 * booked. An open invoice shows the route's "at least" where it states one.
 *
 * A sized invoice is written for what the USDT buys once our fee is off it,
 * less SIZED_PAYOUT_HEADROOM. The deposit is worked out from the invoice at
 * the quote, so an invoice sized from the whole amount cost more than the
 * user entered (about 19.4 USDT for 18 on 2026-12-27) and a balance entered
 * in full never covered it. `pair` is expected priced at what Flashnet will
 * convert (priceLightningPayout does that), and `pair.rate` has our
 * proportional fee off it, so the venue's own rate is put back to size the
 * invoice from the amount it applies to.
 */
export function lightningPayoutFigures(pair: ChainSwapPair, usdt: string, open: boolean, terms: TronConversionTerms): LightningPayoutFigures {
    const sent = new BigNumber(usdt);
    const routeFloor = sent.isLessThan(pair.min) ? pair.min : null;
    if (open) {
        const receive = sent.multipliedBy(pair.rate).decimalPlaces(8, BigNumber.ROUND_DOWN);
        return {
            receiveBtc: receive.toFixed(),
            invoiceSats: null,
            atLeastSats: pair.minSettleAmount
                ? new BigNumber(pair.minSettleAmount).shiftedBy(8).integerValue(BigNumber.ROUND_DOWN).toFixed()
                : null,
            floorUsdt: routeFloor,
        };
    }
    const converted = convertedForSizedPayout(sent, terms);
    const venueRate = new BigNumber(pair.rate).dividedBy(new BigNumber(1).minus(terms.rateFee));
    const sats = converted
        ? converted.multipliedBy(venueRate).multipliedBy(1 - SIZED_PAYOUT_HEADROOM).shiftedBy(8).integerValue(BigNumber.ROUND_DOWN)
        : new BigNumber(0);
    // The backend quotes nothing whose deposit after our fee is under its
    // minimum, a floor the route's own does not include.
    const underBackend = !converted || converted.plus(terms.charge).isLessThan(terms.minimum);
    const backendFloor = underBackend ? sizedPayoutFloorUsdt(null, terms) : null;
    const floors = [routeFloor, backendFloor].filter((f): f is string => f !== null);
    return {
        receiveBtc: sats.shiftedBy(-8).toFixed(),
        invoiceSats: sats.toNumber(),
        atLeastSats: null,
        floorUsdt: floors.length ? BigNumber.max(...floors).toFixed() : null,
    };
}

export type LightningPayoutPricing = {
    readonly pair: ChainSwapPair;
    readonly figures: LightningPayoutFigures;
};

/**
 * Price the Lightning route for a payout into `wallet` and work out the
 * review's figures for `usdt`.
 *
 * An open invoice is priced at the user's USDT, which is the deposit. A sized
 * one is priced at what Flashnet will convert once our fee is off the deposit,
 * because the route's rate moves with size (a fixed network cost is spread
 * over the amount: on 2026-12-29, 16 USDT bought 1,776 sats per USDT and 18
 * bought 1,801), and the invoice is then checked against the route: when the
 * route will not pay it, the figures carry the least USDT to enter instead,
 * found by pricing larger payouts. That check is best effort; a route that
 * cannot be asked leaves the quote step to refuse.
 */
export async function priceLightningPayout(wallet: LightningPayoutWallet, usdt: string, terms: TronConversionTerms): Promise<LightningPayoutPricing> {
    const open = offersOpenInvoice(wallet);
    const converted = open ? null : convertedForSizedPayout(usdt, terms);
    const pricedAt = open ? usdt : converted?.toFixed(6, BigNumber.ROUND_DOWN);
    const pair = await getFlashnetPair(USDT_ON_TRON, LIGHTNING_BTC, pricedAt);
    let figures = lightningPayoutFigures(pair, usdt, open, terms);
    if (!open && figures.invoiceSats && !figures.floorUsdt) {
        try {
            const invoiceBtc = new BigNumber(figures.invoiceSats).shiftedBy(-8).toFixed();
            const floor = await getFlashnetPayoutFloor(USDT_ON_TRON, LIGHTNING_BTC, invoiceBtc);
            if (floor.settleAmount !== invoiceBtc) {
                figures = { ...figures, floorUsdt: sizedPayoutFloorUsdt(floor.depositAmount, terms) };
            }
        } catch {
            // The quote step prices the swap for real and refuses what the
            // route will not take, naming the floor then.
        }
    }
    return { pair, figures };
}

/**
 * The least USDT to enter for a sized payout, once Flashnet has refused the
 * invoice written for `invoiceBtc` as too small: the smallest payout the route
 * prices, worked back through our fee to the amount to enter. Null when the
 * route cannot say.
 */
export async function sizedPayoutFloor(invoiceBtc: string): Promise<string | null> {
    const terms = await getTronConversionTerms();
    try {
        const floor = await getFlashnetPayoutFloor(USDT_ON_TRON, LIGHTNING_BTC, invoiceBtc);
        return sizedPayoutFloorUsdt(floor.depositAmount, terms);
    } catch {
        return null;
    }
}

/**
 * A BOLT11 invoice on that wallet for the swap's payout.
 *
 * Open where the rail allows it (CoinOS writes an invoice with no amount),
 * so the user's USDT is the amount and Flashnet quotes exact-in, the route
 * that takes small swaps: measured on 2026-12-25, exact-out on the Lightning
 * route refused payouts under about 31,000 sats while exact-in priced 16.5
 * USDT. Sized for `sats` where the rail cannot leave the amount open (the
 * Bark Vault's invoice carries one), and the quote then works backwards, so
 * `sats` must already be the figure lightningPayoutFigures sized.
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
    const bolt11 = open ? await provider.createOpenInvoice!() : await provider.createInvoice(sats, 'Swap USDT to bitcoin');
    if (!bolt11 || typeof bolt11 !== 'string') {
        throw new Error(`${provider.displayName} did not give an invoice to pay into. Try again.`);
    }
    return { bolt11, open };
}
