/**
 * What the swap screens say: why a quote was not given, and where a swap is.
 *
 * Kept out of the screens so the mapping, which decides what a user is told
 * about their money, is unit-tested. Every refusal names what to do next, and
 * nothing here claims money moved or did not move beyond what the record
 * knows: an unconfirmed deposit is never described as not sent.
 */

import type { BitcoinSaleSource } from './sellSource';
import BigNumber from 'bignumber.js';

import {
    AmountOutOfRangeError,
    ChainSwapError,
    InvalidAddressError,
    JurisdictionBlockedError,
    QuoteExpiredError,
    VenueConfigError,
    VenueUnavailableError,
} from '../chainSwap/types';
import loc from '../../../loc';
import type { PreparedUsdtConversion } from './conversion';
import { formatUsdtAmount, formatUsdtExact } from './format';
import { TronSendError } from './send';
import { formatSats } from './swapDestination';
import type { UsdtSwapRecord } from './swapRun';

/** What the confirm screen offers after a refusal. */
export type QuoteRefusalAction = 'retry' | 'change_amount' | 'change_destination' | 'none';

export type QuoteRefusal = { readonly message: string; readonly action: QuoteRefusalAction };

/** "a minute", "12 minutes", "3 hours". */
function waitPhrase(seconds: number): string {
    const minutes = Math.ceil(seconds / 60);
    if (minutes <= 1) return 'a minute';
    if (minutes < 90) return `${minutes} minutes`;
    return `${Math.round(minutes / 60)} hours`;
}

/**
 * Why prepareUsdtConversion booked nothing.
 *
 * `ownInvoice` says the invoice was written by a wallet of this app for the
 * amount the user entered (a sized payout). Its size is then the user's
 * amount, not a destination they could swap for another.
 */
export function describeNotReady(
    notReady: Exclude<PreparedUsdtConversion, { ready: true }>,
    exactOut: boolean,
    ownInvoice = false,
): QuoteRefusal {
    switch (notReady.code) {
        case 'INSUFFICIENT_USDT':
            if (exactOut && ownInvoice) {
                return {
                    message: 'Your USDT balance does not cover this swap at the current price. Enter a smaller amount.',
                    action: 'change_amount',
                };
            }
            return exactOut
                ? {
                      message: 'Your USDT balance does not cover this invoice. Receive more USDT, or use a smaller invoice.',
                      action: 'change_destination',
                  }
                : { message: 'Your USDT balance is lower than this amount. Enter a smaller amount.', action: 'change_amount' };
        case 'BANDWIDTH_UNAVAILABLE':
            return notReady.retryAfterSeconds !== undefined
                ? {
                      message: `This wallet has used its free Tron network allowance for now. It refills over the day, so try again in about ${waitPhrase(notReady.retryAfterSeconds)}.`,
                      action: 'retry',
                  }
                : {
                      message: "This wallet's free Tron network allowance is too small for a transfer. Contact Cypher Box support.",
                      action: 'none',
                  };
    }
}

/**
 * The Lightning route's real floor, once Flashnet has refused an amount as
 * too small without saying how small is too small.
 *
 * Flashnet's `amount_too_small` on that route carries no bounds (measured
 * 2026-12-25: exact-out 30,000 sats refused bare, 33,300 priced), so the
 * floor is found by pricing the route at rising sizes (getFlashnetPair's
 * probe) and told here in the user's terms: USDT when they fixed the USDT,
 * the payout in sats and USDT when an invoice fixed the sats.
 */
export function describeLightningFloor(pair: { readonly min: string; readonly rate: string }, exactOut: boolean): QuoteRefusal {
    const usdt = formatUsdtExact(pair.min);
    if (!exactOut) {
        return { message: `The smallest swap to a Lightning wallet right now is about ${usdt} USDT. Enter a larger amount.`, action: 'change_amount' };
    }
    const sats = new BigNumber(pair.min).multipliedBy(pair.rate).shiftedBy(8).integerValue(BigNumber.ROUND_CEIL);
    const payout = sats.isFinite() && sats.isGreaterThan(0) ? `about ${formatSats(sats.toFixed())} sats (${usdt} USDT)` : `about ${usdt} USDT`;
    return { message: `The smallest Lightning payout right now is ${payout}. Use a larger invoice.`, action: 'change_destination' };
}

/**
 * The least to enter for a payout into a wallet of this app whose invoice
 * carries an amount, once the route refused the one sized from the user's
 * USDT. `floorUsdt` is that amount in the user's terms (sizedPayoutFloor);
 * null when the route could not be made to say, which still names the remedy.
 */
export function describeSizedPayoutFloor(walletName: string, floorUsdt: string | null): QuoteRefusal {
    const message = floorUsdt
        ? `The smallest swap into your ${walletName} right now is about ${formatUsdtExact(floorUsdt)} USDT. Enter a larger amount.`
        : `This swap is too small for the Lightning route right now. Enter a larger amount.`;
    return { message, action: 'change_amount' };
}

/** Whether a quote refusal is a size refusal that named no floor, which the Lightning route is known to send. */
export const isBareSizeRefusal = (error: unknown): boolean =>
    error instanceof AmountOutOfRangeError && error.min === undefined && error.max === undefined;

/** Why asking for a quote failed. */
export function describeQuoteError(error: unknown, exactOut: boolean): QuoteRefusal {
    if (error instanceof TronSendError) {
        return { message: error.message, action: error.remedy === 'none' ? 'none' : 'retry' };
    }
    if (error instanceof AmountOutOfRangeError) {
        if (error.min !== undefined) {
            return exactOut
                ? {
                      message: `The smallest swap is ${formatUsdtExact(error.min)} USDT, and this invoice needs less. Use a larger invoice.`,
                      action: 'change_destination',
                  }
                : {
                      message: `The smallest swap is ${formatUsdtExact(error.min)} USDT. Enter a larger amount.`,
                      action: 'change_amount',
                  };
        }
        if (error.max !== undefined) {
            return exactOut
                ? { message: 'This invoice is larger than one swap can pay. Use a smaller invoice.', action: 'change_destination' }
                : {
                      message: `The most one swap can take is ${formatUsdtExact(error.max)} USDT. Enter a smaller amount.`,
                      action: 'change_amount',
                  };
        }
        return exactOut
            ? { message: 'Flashnet cannot pay an invoice of this size. Use a different invoice.', action: 'change_destination' }
            : { message: 'Flashnet does not take this amount. Enter a different amount.', action: 'change_amount' };
    }
    if (error instanceof InvalidAddressError) {
        return error.field === 'settle'
            ? { message: 'Flashnet did not accept this destination. Check it, or use a different one.', action: 'change_destination' }
            : { message: "Flashnet did not accept this wallet's Tron address for refunds. Try again later.", action: 'retry' };
    }
    if (error instanceof JurisdictionBlockedError) {
        return { message: 'Swaps are not available in your region.', action: 'none' };
    }
    if (error instanceof VenueUnavailableError) {
        return { message: 'Flashnet is not responding right now. Nothing was booked. Try again shortly.', action: 'retry' };
    }
    if (error instanceof VenueConfigError) {
        return { message: 'Swaps are not available right now. Nothing was booked. Try again later.', action: 'retry' };
    }
    if (error instanceof QuoteExpiredError) {
        return { message: 'The quote expired before it could be used. Get a new one.', action: 'retry' };
    }
    if (error instanceof ChainSwapError) {
        return {
            message: 'Flashnet could not quote this swap. Try again, or use a different destination.',
            action: 'retry',
        };
    }
    return { message: 'Could not get a quote. Check your connection and try again.', action: 'retry' };
}

/* ------------------------------------------------------------------ */
/* Progress                                                            */
/* ------------------------------------------------------------------ */

export type SwapStepState = 'done' | 'active' | 'pending';

export type SwapStep = { readonly label: string; readonly state: SwapStepState };

export type UsdtSwapView = {
    readonly title: string;
    readonly detail: string;
    /** A line about a slow or stuck swap, or an order that could not be read. */
    readonly notice?: string;
    readonly tone: 'working' | 'success' | 'problem';
    /** The steps of a swap on its way, or null once it left that path. */
    readonly steps: readonly SwapStep[] | null;
    /** Show the swap's references and how to reach support. */
    readonly showSupport: boolean;
    /** Work is under way: show a spinner. */
    readonly busy: boolean;
};

const STEP_LABELS = ['Deposit sent', 'Received by Flashnet', 'Swapped to bitcoin', 'Bitcoin delivered'] as const;

/** The steps with the first `done` finished and the next one under way. */
function steps(done: number): SwapStep[] {
    return STEP_LABELS.map((label, i) => ({
        label,
        state: i < done ? 'done' : i === done ? 'active' : 'pending',
    }));
}

/** A long invoice or address, shortened for a sentence. */
export function shortDestination(value: string): string {
    return value.length > 24 ? `${value.slice(0, 12)}...${value.slice(-8)}` : value;
}

const SUPPORT_LINE = 'contact Cypher Box support with the reference below';

/**
 * What a settled on-chain payout still owes the user.
 *
 * Exported because the success screen says it too, under its own heading
 * rather than inside this sentence, and the two must not drift. A settled
 * swap over Lightning is finished; one on chain is broadcast, and this is the
 * difference.
 */
export const ONCHAIN_CONFIRM_NOTE = 'On-chain bitcoin can take an hour or more to confirm.';

/** The sats a swap delivers: Flashnet's figure once it has one, the quote's until then. */
export function settleSats(record: UsdtSwapRecord): string {
    const btc = record.order.settleAmount ?? record.quote.settleAmount;
    return formatSats(new BigNumber(btc).shiftedBy(8).toFixed(0, BigNumber.ROUND_DOWN));
}

function finished(record: UsdtSwapRecord, onchain: boolean): UsdtSwapView {
    const done = (title: string, detail: string): UsdtSwapView => ({
        title,
        detail,
        tone: 'problem',
        steps: null,
        showSupport: true,
        busy: false,
    });
    switch (record.order.status) {
        case 'settled': {
            const to = shortDestination(record.order.settleAddress);
            return {
                title: 'Swap complete',
                detail: onchain
                    ? `${settleSats(record)} sats sent to ${to}. ${ONCHAIN_CONFIRM_NOTE}`
                    : `${settleSats(record)} sats paid to ${to}.`,
                tone: 'success',
                steps: steps(STEP_LABELS.length),
                showSupport: false,
                busy: false,
            };
        }
        case 'refunded':
            return done(
                'USDT returned',
                'Flashnet could not complete the swap and returned your USDT to your wallet. It can be less than you sent, because fees already paid are not returned.',
            );
        case 'expired':
            return done(
                'Swap expired',
                `Flashnet did not complete this swap in time. If your USDT left your wallet and has not come back, ${SUPPORT_LINE}.`,
            );
        case 'failed':
        default:
            return done(
                'Swap failed',
                `Flashnet reported that this swap failed. If your USDT left your wallet and has not come back, ${SUPPORT_LINE}.`,
            );
    }
}

function following(record: UsdtSwapRecord, usdt: string, onchain: boolean): UsdtSwapView {
    const stalled = record.stall === 'stalled';
    const progress = record.followError
        ? record.followError
        : stalled
          ? `This swap has not moved for a while. It can still finish, but ${SUPPORT_LINE}.`
          : record.stall === 'slow'
            ? 'This is taking longer than usual. It can still finish, and there is nothing to do yet.'
            : undefined;
    // A Bark Vault takes a Lightning payment in only while the app is open
    // to ask the Ark server for it, and Flashnet pays minutes after the
    // deposit, when the user may have left. Said the whole way through, so
    // they know before the payout rather than after it fails.
    const keepOpen = record.request.payout === 'ark' ? loc.cypherbox.usdt_sale.bark_keep_open_notice : undefined;
    const notice = progress && keepOpen ? `${progress} ${keepOpen}` : progress ?? keepOpen;
    const working = (title: string, detail: string, done: number): UsdtSwapView => ({
        title,
        detail,
        ...(notice ? { notice } : {}),
        tone: stalled ? 'problem' : 'working',
        steps: steps(done),
        showSupport: stalled,
        busy: true,
    });

    switch (record.order.status) {
        case 'awaiting_deposit':
            return working(
                'Waiting for Flashnet',
                `Your ${usdt} USDT deposit is on the Tron network. Flashnet usually picks it up within a minute.`,
                1,
            );
        case 'confirming':
            return working('Flashnet has your deposit', 'It is confirming the deposit before the swap.', 1);
        case 'processing':
            return working('Swapping to bitcoin', 'Flashnet is swapping your USDT for bitcoin.', 2);
        case 'held':
            return {
                title: 'Held for review',
                detail: `Flashnet has paused this swap for a check. It can still complete, or be refunded to your wallet. If it stays here, ${SUPPORT_LINE}.`,
                ...(record.followError ? { notice: record.followError } : {}),
                tone: 'problem',
                steps: steps(2),
                showSupport: true,
                busy: true,
            };
        case 'settling':
            return onchain
                ? working('Sending your bitcoin', 'Flashnet is sending the bitcoin on chain.', 3)
                : working('Paying out over Lightning', 'Flashnet is paying the bitcoin over Lightning.', 3);
        case 'refunding':
            return {
                title: 'Returning your USDT',
                detail: 'Flashnet could not complete the swap and is returning your USDT to your wallet.',
                ...(notice ? { notice } : {}),
                tone: 'problem',
                steps: null,
                showSupport: stalled,
                busy: true,
            };
        default:
            // A terminal status, read in the moment before the record is
            // marked finished.
            return finished(record, onchain);
    }
}

/* ------------------------------------------------------------------ */
/* Selling bitcoin from the Bark Vault                                 */
/* ------------------------------------------------------------------ */

/** Whether the record sells bitcoin for USDT rather than depositing USDT. */
export const isSaleRecord = (record: UsdtSwapRecord): boolean => !!record.sale;

/** The wallet a sale pays from, as the screens name it: the Bark, Hot or Cold Vault, or a Strike account. */
export function saleSourceName(source: BitcoinSaleSource | undefined): string {
    const t = loc.cypherbox.usdt_sale;
    switch (source) {
        case 'strike':
            return t.wallet_strike;
        case 'hot':
            return t.wallet_hot;
        case 'cold':
            return t.wallet_cold;
        default:
            return t.wallet_bark;
    }
}

/** The USDT a sale delivers: Flashnet's figure once it has one, the quote's until then. */
export function saleUsdt(record: UsdtSwapRecord): string {
    return formatUsdtAmount(record.order.settleAmount ?? record.quote.settleAmount);
}

const fmt = (text: string, values: Record<string, string | number>): string => String(loc.formatString(text, values));

function saleSteps(done: number, wallet: string): SwapStep[] {
    const t = loc.cypherbox.usdt_sale;
    return [fmt(t.step_sent, { wallet }), t.step_received, t.step_swapped, t.step_delivered].map((label, i) => ({
        label,
        state: i < done ? 'done' : i === done ? 'active' : 'pending',
    }));
}

function saleFinished(record: UsdtSwapRecord): UsdtSwapView {
    const t = loc.cypherbox.usdt_sale;
    const wallet = saleSourceName(record.sale?.source);
    const done = (title: string, detail: string): UsdtSwapView => ({
        title,
        detail: fmt(detail, { wallet }),
        tone: 'problem',
        steps: null,
        showSupport: true,
        busy: false,
    });
    switch (record.order.status) {
        case 'settled':
            return {
                title: t.complete_title,
                detail: fmt(t.complete_detail, { usdt: saleUsdt(record), to: shortDestination(record.order.settleAddress) }),
                tone: 'success',
                steps: saleSteps(4, wallet),
                showSupport: false,
                busy: false,
            };
        case 'refunded':
            return done(t.refunded_title, t.refunded_detail);
        case 'expired':
            return done(t.expired_title, t.expired_detail);
        case 'failed':
        default:
            return done(t.failed_title, t.failed_detail);
    }
}

/**
 * A sale on its way. Differs from a deposit's `following` in one rule: an
 * on-chain deposit waits on bitcoin confirmations, which routinely take longer
 * than the stall thresholds tuned for Tron, so while Flashnet is still waiting
 * for the transaction a stall is told as slow, not as a problem.
 */
function saleFollowing(record: UsdtSwapRecord): UsdtSwapView {
    const t = loc.cypherbox.usdt_sale;
    const wallet = saleSourceName(record.sale?.source);
    const sats = formatSats(record.sale?.depositSats ?? 0);
    const onchain = record.sale?.rail !== 'lightning';
    const status = record.order.status;
    const waitingOnChain = onchain && (status === 'awaiting_deposit' || status === 'confirming');
    const stalled = record.stall === 'stalled' && !waitingOnChain;
    const notice = record.followError
        ? record.followError
        : stalled
          ? t.stalled_notice
          : record.stall === 'slow' || record.stall === 'stalled'
            ? waitingOnChain
                ? t.onchain_slow_notice
                : t.slow_notice
            : undefined;
    const working = (title: string, detail: string, done: number): UsdtSwapView => ({
        title,
        detail,
        ...(notice ? { notice } : {}),
        tone: stalled ? 'problem' : 'working',
        steps: saleSteps(done, wallet),
        showSupport: stalled,
        busy: true,
    });
    switch (status) {
        case 'awaiting_deposit':
            // On chain the transaction is out and needs confirmations before
            // Flashnet acts, which is what the user is waiting on, so the
            // title says that rather than naming Flashnet.
            return working(
                onchain ? t.awaiting_onchain_title : t.awaiting_title,
                fmt(onchain ? t.awaiting_onchain_detail : t.awaiting_lightning_detail, { sats }),
                1,
            );
        case 'confirming':
            return working(t.confirming_title, t.confirming_detail, 1);
        case 'processing':
            return working(t.processing_title, t.processing_detail, 2);
        case 'held':
            return {
                title: t.held_title,
                detail: fmt(t.held_detail, { wallet }),
                ...(record.followError ? { notice: record.followError } : {}),
                tone: 'problem',
                steps: saleSteps(2, wallet),
                showSupport: true,
                busy: true,
            };
        case 'settling':
            return working(t.settling_title, t.settling_detail, 3);
        case 'refunding':
            return {
                title: t.refunding_title,
                detail: fmt(t.refunding_detail, { wallet }),
                ...(notice ? { notice } : {}),
                tone: 'problem',
                steps: null,
                showSupport: stalled,
                busy: true,
            };
        default:
            return saleFinished(record);
    }
}

function describeSale(record: UsdtSwapRecord): UsdtSwapView {
    const t = loc.cypherbox.usdt_sale;
    const wallet = saleSourceName(record.sale?.source);
    const sats = formatSats(record.sale?.depositSats ?? 0);
    const problem = (title: string, detail: string, showSupport = true): UsdtSwapView => ({
        title,
        detail,
        tone: 'problem',
        steps: null,
        showSupport,
        busy: false,
    });
    switch (record.phase) {
        case 'sending':
            return {
                title: fmt(t.sending_title, { wallet }),
                detail: fmt(t.sending_detail, { sats, wallet }),
                tone: 'working',
                steps: saleSteps(0, wallet),
                showSupport: false,
                busy: true,
            };
        case 'checking':
            return {
                title: t.checking_title,
                detail: fmt(t.checking_detail, { wallet }),
                tone: 'working',
                steps: saleSteps(0, wallet),
                showSupport: false,
                busy: true,
            };
        case 'unconfirmed':
            return problem(t.unconfirmed_title, record.sendError?.message ?? fmt(t.unconfirmed_detail, { wallet }));
        case 'not_sent':
            return problem(t.not_sent_title, record.sendError?.message ?? fmt(t.not_sent_detail, { wallet }), false);
        case 'following':
            return saleFollowing(record);
        case 'finished':
            return saleFinished(record);
    }
}

/** Where a swap is, for the progress screen. */
export function describeUsdtSwap(record: UsdtSwapRecord): UsdtSwapView {
    if (record.sale) return describeSale(record);
    const usdt = formatUsdtExact(record.quote.depositAmount);
    const onchain = record.order.settleAsset.network === 'bitcoin';
    const problem = (title: string, detail: string, showSupport = true): UsdtSwapView => ({
        title,
        detail,
        tone: 'problem',
        steps: null,
        showSupport,
        busy: false,
    });

    switch (record.phase) {
        case 'sending':
            return {
                title: 'Sending your USDT',
                detail: `Your ${usdt} USDT deposit is on its way to Flashnet. This usually takes about a minute.`,
                tone: 'working',
                steps: steps(0),
                showSupport: false,
                busy: true,
            };
        case 'checking':
            return {
                title: 'Checking your deposit',
                detail: 'The app closed while your deposit was being sent. Checking the Tron network to see whether it went out.',
                tone: 'working',
                steps: steps(0),
                showSupport: false,
                busy: true,
            };
        case 'unconfirmed':
            return problem('Deposit not confirmed yet', record.sendError?.message ?? 'Could not confirm whether your deposit went out.');
        case 'not_sent':
            return problem(
                'Nothing was sent',
                record.sendError?.message ?? 'The deposit did not go out, so no USDT moved.',
                false,
            );
        case 'following':
            return following(record, usdt, onchain);
        case 'finished':
            return finished(record, onchain);
    }
}
