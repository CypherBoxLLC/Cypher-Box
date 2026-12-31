/**
 * Sizing a Lightning payout when the receiving wallet has to name the amount.
 *
 * CoinOS writes an invoice with no amount, so a swap into it is quoted from
 * the user's USDT (exact_in). The Bark Vault's invoice carries an amount, so
 * that swap is quoted backwards from the invoice (exact_out) and the USDT
 * taken is whatever Flashnet works out. What goes on the invoice therefore
 * decides what the user pays. Until 2026-12-31 it was the entered USDT at the
 * route's rate with nothing off for our fee, so an 18 USDT entry asked for a
 * payout costing about 19.4, and a balance entered in full never covered its
 * own invoice.
 *
 * Our fee reaches Flashnet as an affiliate rate it takes from the deposit
 * (TronConversionTerms): a share of the amount plus a flat part, both grossed
 * up for what Flashnet keeps. On an exact_out quote the backend sizes the flat
 * part on the deposit Flashnet estimates it needs, which is the deposit AFTER
 * our fee. So for a deposit D, the amount x Flashnet is left to convert obeys
 *
 *     x = D * (1 - rateFee) - D * flatFee / x
 *
 * a quadratic in x, solved here and inverted for the floor messages. Relay's
 * charge on the deposit, where the backend reports one, then comes off x
 * before the route's rate applies.
 *
 * Flashnet is taken to gross the deposit up by the rate (x / (1 - fee)). If
 * it adds the fee on instead, every figure here errs by under one percent at
 * the sizes we serve, and in the safe direction: a smaller invoice, a higher
 * stated floor.
 */

import BigNumber from 'bignumber.js';

import type { TronConversionTerms } from '../../api/flashnetAPIs';

/**
 * The share of the estimate kept off a sized invoice, for the price moving
 * between the review and the quote. Only a balance entered in full feels it:
 * any other deposit is simply worked out from the invoice at the quote. What
 * it costs is that much of the entered USDT staying in the wallet.
 */
export const SIZED_PAYOUT_HEADROOM = 0.01;

type FeeTerms = Pick<TronConversionTerms, 'charge' | 'flatFee' | 'rateFee'>;

const ONE = new BigNumber(1);

/**
 * What Flashnet converts at its rate when `usdt` is deposited on an exact_out
 * quote: the deposit less our fee as the backend sizes it there, less Relay's
 * charge. Null when the deposit cannot even carry the fee.
 */
export function convertedForSizedPayout(usdt: BigNumber.Value, terms: FeeTerms): BigNumber | null {
    const deposit = new BigNumber(usdt);
    const kept = ONE.minus(terms.rateFee);
    if (!deposit.isFinite() || deposit.isLessThanOrEqualTo(0) || kept.isLessThanOrEqualTo(0)) return null;
    // x^2 - D*kept*x + D*flatFee = 0. The larger root is the conversion; the
    // smaller is a deposit eaten by its own fee.
    const half = deposit.multipliedBy(kept);
    const discriminant = half.pow(2).minus(deposit.multipliedBy(terms.flatFee).multipliedBy(4));
    if (discriminant.isLessThan(0)) return null;
    const afterFee = half.plus(discriminant.sqrt()).dividedBy(2);
    const converted = afterFee.minus(terms.charge);
    return converted.isGreaterThan(0) ? converted : null;
}

/**
 * The deposit whose exact_out quote leaves Flashnet `converted` USDT to
 * convert, the inverse of convertedForSizedPayout. Null when no deposit does.
 */
export function depositForConverted(converted: BigNumber.Value, terms: FeeTerms): BigNumber | null {
    const afterFee = new BigNumber(converted).plus(terms.charge);
    if (!afterFee.isFinite() || afterFee.isLessThanOrEqualTo(0)) return null;
    const divisor = afterFee.multipliedBy(ONE.minus(terms.rateFee)).minus(terms.flatFee);
    if (divisor.isLessThanOrEqualTo(0)) return null;
    return afterFee.pow(2).dividedBy(divisor);
}

/**
 * The least USDT to enter so the invoice this sizing writes is one the route
 * pays, as the amount screen takes it: whole cents, rounded up.
 *
 * `venueDeposit` is what Flashnet needs for the smallest payout it prices,
 * before our fee (getFlashnetPayoutFloor), or null when only the backend's own
 * minimum is known. The headroom is put back, so the invoice written from the
 * answer reaches that payout. The backend quotes nothing whose deposit after
 * our fee is under its minimum, so that floor is applied too, in the user's
 * terms. Null when the terms allow no such deposit.
 */
export function sizedPayoutFloorUsdt(venueDeposit: BigNumber.Value | null, terms: TronConversionTerms): string | null {
    const forPayout =
        venueDeposit === null ? null : depositForConverted(new BigNumber(venueDeposit).dividedBy(ONE.minus(SIZED_PAYOUT_HEADROOM)), terms);
    const forBackend = depositForConverted(new BigNumber(terms.minimum).minus(terms.charge), terms);
    const floors = [forPayout, forBackend].filter((d): d is BigNumber => d !== null);
    if (floors.length === 0) return null;
    return BigNumber.max(...floors).toFixed(2, BigNumber.ROUND_UP);
}
