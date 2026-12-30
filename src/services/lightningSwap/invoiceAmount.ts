/**
 * lightningSwap/invoiceAmount: read the amount a BOLT11 invoice asks for.
 *
 * Kept apart from the engine so the engine stays a thin orchestrator and the
 * amount rule can be tested on its own.
 */

import bolt11 from 'bolt11';

/**
 * The amount an invoice asks for, in millisats, or null when the invoice
 * carries no amount or cannot be decoded.
 *
 * Millisats, not sats: an invoice can ask for a fraction of a sat, and a read
 * rounded to whole sats would report 1000.999 sats as 1000.
 */
export function decodeInvoiceMsat(invoice: string): bigint | null {
    try {
        const msat = bolt11.decode(invoice).millisatoshis;
        if (typeof msat !== 'string' || !/^\d+$/.test(msat)) return null;
        const value = BigInt(msat);
        return value > BigInt(0) ? value : null;
    } catch {
        return null;
    }
}

/**
 * True when `invoice` asks for exactly `amountSats`: not more, not less, and
 * not "any amount". False for an invoice that cannot be decoded and for an
 * amount that is not a whole, positive number of sats.
 */
export function invoiceAsksExactly(invoice: string, amountSats: number): boolean {
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) return false;
    const msat = decodeInvoiceMsat(invoice);
    return msat !== null && msat === BigInt(amountSats) * BigInt(1000);
}
