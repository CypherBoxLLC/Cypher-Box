/**
 * A sale of bitcoin paid by a vault's own send.
 *
 * The Bark Vault and Strike pay a sale inside the swap runner, which records
 * the swap before it pays. The Hot and Cold Vaults cannot: their coins leave
 * through the vault send screens, which price the fee, route the change and
 * broadcast, and the Cold Vault signs on another device in between. So the
 * review books the sale here once Flashnet has quoted it, the vault send runs
 * as it always has, and the confirm screen that broadcasts hands the sale to
 * the runner with the transaction id, already at the "following" stage. From
 * there it is any other sale: the progress screen, the USDT card and history
 * follow it, and a restart picks it up.
 *
 * One booking at a time, in memory only. A quote lasts two minutes, so a
 * booking that outlives the process is dead anyway, and the deposit address
 * is what ties a broadcast back to it: no other send goes to that address.
 */
import type { PreparedBitcoinSale } from './sellConversion';
import type { UsdtSwapRecord, UsdtSwapRunner } from './swapRun';

export type VaultSaleSource = 'hot' | 'cold';

export type BookedVaultSale = {
    readonly prepared: PreparedBitcoinSale;
    /** Which vault pays. */
    readonly source: VaultSaleSource;
    /** What the record will say was asked for. */
    readonly request: UsdtSwapRecord['request'];
};

let booked: BookedVaultSale | null = null;

/** Keep the sale the review just priced, for the send that pays it. Replaces any earlier booking. */
export function bookVaultSale(sale: BookedVaultSale): void {
    booked = sale;
}

/** The booked sale whose deposit address this is, or null when the address is another send's. */
export function bookedVaultSale(depositAddress: string | null | undefined): BookedVaultSale | null {
    if (!booked || !depositAddress) return null;
    return booked.prepared.depositAddress === depositAddress ? booked : null;
}

/** Drop the booking: the sale was handed to the runner, or the user walked away from it. */
export function forgetVaultSale(): void {
    booked = null;
}

export type VaultBroadcast = {
    /** Where the transaction pays: the sale's deposit address, or anything else. */
    readonly to: string | null | undefined;
    /** The transaction, as broadcast. */
    readonly txID: string;
    /** The miner fee it paid, in sats, when the screen knows it. */
    readonly feeSats: number | null;
};

/**
 * What a vault send does once its transaction is out.
 *
 * Returns true when the transaction paid a booked sale and the runner now
 * follows it, so the screen shows the swap's progress. False means an ordinary
 * send, or a sale the runner could not take because another swap is still
 * under way: the coins are out either way, so the plain broadcast screen is
 * right, and the booking is dropped since there is nothing to hand it to.
 */
export function recordVaultSaleBroadcast(
    runner: Pick<UsdtSwapRunner, 'canStart' | 'startVaultSale'>,
    broadcast: VaultBroadcast,
): boolean {
    const sale = bookedVaultSale(broadcast.to);
    if (!sale) return false;
    forgetVaultSale();
    if (!runner.canStart()) {
        console.warn(`[USDT swap] a vault paid sale ${sale.prepared.quote.id} while another swap is under way: not followed`);
        return false;
    }
    runner.startVaultSale({
        prepared: sale.prepared,
        source: sale.source,
        request: sale.request,
        txID: broadcast.txID,
        feeSats: broadcast.feeSats,
    });
    return true;
}
