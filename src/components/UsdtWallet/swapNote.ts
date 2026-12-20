/**
 * What the USDT card says about the stored swap, and what its Swap button
 * does while one is stored.
 *
 * The runner keeps one swap record from the moment a swap is booked until it
 * is dismissed, and that record outlives the progress screen: a user who
 * leaves it with Home while Flashnet is still paying out comes back to a card
 * that, until now, showed nothing about the swap under way and whose Swap
 * button silently reopened the old swap, settled or not. The card now says
 * what is under way, and only a swap that still needs watching takes the
 * button over.
 *
 * Pure, so the rules can be tested without rendering the card.
 */
import { formatUsdtAmount } from "@Cypher/services/tron/format";
import { formatBitcoinAmount } from "@Cypher/services/tron/swapConvert";
import type { UsdtSwapRecord } from "@Cypher/services/tron/swapRun";

/** Whether the stored swap is still moving: sent, being checked, or followed. */
export function isSwapUnderWay(record: UsdtSwapRecord | null | undefined): boolean {
    return !!record && record.phase !== 'finished' && record.phase !== 'not_sent';
}

export type SwapButtonAction =
    /** No swap stored: book the one typed on the card. */
    | 'start'
    /** A swap still under way, or one that was not sent: show it instead. */
    | 'reopen'
    /** A settled swap: drop it (history keeps it) and book the one typed. */
    | 'clear';

/**
 * While a deposit could still land, starting another swap could pay twice,
 * so the button shows the swap under way instead. A swap that was not sent
 * is shown too, since its screen says why and offers the retry. A settled
 * swap has nothing left to protect.
 */
export function swapButtonAction(record: UsdtSwapRecord | null | undefined): SwapButtonAction {
    if (!record) return 'start';
    if (record.phase === 'finished') return 'clear';
    return 'reopen';
}

export type SwapNote = { readonly text: string; readonly warning: boolean };

/**
 * The line under the fields while a swap is stored, in place of the price:
 * what is moving, and that a tap follows it. Null once the swap has settled,
 * when the balance tells the story and the price line returns.
 */
export function swapNote(record: UsdtSwapRecord | null | undefined): SwapNote | null {
    if (!record) return null;
    if (record.phase === 'finished') return null;
    if (record.phase === 'not_sent') {
        return { text: 'The last swap was not sent. Tap to see why.', warning: true };
    }
    const usdt = formatUsdtAmount(record.request.usdtAmount);
    const text = record.sale
        ? `Selling ${formatBitcoinAmount(record.sale.amountBtc)} BTC for ~${usdt} USDT. Tap to follow.`
        : `Swapping ${usdt} USDT to bitcoin. Tap to follow.`;
    return { text, warning: false };
}
