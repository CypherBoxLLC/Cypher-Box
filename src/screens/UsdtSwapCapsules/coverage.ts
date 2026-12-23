/**
 * Which capsules pay a bitcoin sale for USDT, and whether they cover it.
 *
 * The quote fixed the deposit to the satoshi, so the picker's one question is
 * whether the ticked capsules add up to at least that. Everything the screen
 * says about the selection (the running total, what is still missing, whether
 * Next is live, whether the vault could ever cover it) is worked out here, with
 * no React in the way, so it can be tested on plain numbers.
 */

import { outpointKey, selectCapsules, selectedTotalSats, type SelectableUtxo } from '@Cypher/helpers/capsuleSelection';

/** What SwapReview booked, carried into the picker and on to the vault send. */
export type VaultSale = {
    /** Flashnet's bitcoin deposit address for this quote. */
    readonly depositAddress: string;
    /** The deposit, in sats, exactly as quoted. */
    readonly depositSats: number;
    /** The USDT the quote settles, as a decimal string. */
    readonly settleUsd: string;
    /** USD per bitcoin implied by the quote, two decimals, for the vault screens' USD figures. */
    readonly usdPerBtc: string;
};

/** A capsule as the vault send expects it in `capsulesData`. */
export type CapsuleData = {
    readonly id: string;
    readonly value: number;
    readonly address: string;
};

export type Coverage = {
    /** Sats in the ticked capsules. */
    readonly tickedSats: number;
    /** How many capsules are ticked (ids with no matching capsule do not count). */
    readonly tickedCount: number;
    /** Sats still needed before the ticked capsules cover the deposit; 0 once they do. */
    readonly missingSats: number;
    /** Ticked capsules cover the deposit. */
    readonly covered: boolean;
    /** Sats in every spendable capsule the vault has. */
    readonly vaultSats: number;
    /** The vault holds enough in all, whatever is ticked so far. */
    readonly vaultCanCover: boolean;
    /** Next may go on: at least one capsule ticked and the deposit covered. */
    readonly canContinue: boolean;
};

/** Sats still needed to reach `neededSats`, never negative. */
export function missingSats(tickedSats: number, neededSats: number): number {
    const need = Math.max(0, Math.ceil(Number(neededSats) || 0));
    const have = Math.max(0, Math.floor(Number(tickedSats) || 0));
    return Math.max(0, need - have);
}

/**
 * The selection against the sale.
 *
 * `canContinue` is deliberately not just `covered`: a deposit of 0 sats would
 * otherwise be coverable by nothing, and the vault send refuses an empty
 * selection anyway. The network fee is not counted here: the vault send prices
 * it against the chosen fee rate and refuses a selection that cannot pay both.
 */
export function summarizeCoverage(
    utxo: readonly SelectableUtxo[] | null | undefined,
    ids: readonly string[] | null | undefined,
    neededSats: number,
): Coverage {
    const all = utxo ?? [];
    const ticked = selectCapsules(all, ids);
    const tickedSats = selectedTotalSats(ticked);
    const vaultSats = selectedTotalSats(all);
    const missing = missingSats(tickedSats, neededSats);
    const covered = missing === 0;
    return {
        tickedSats,
        tickedCount: ticked.length,
        missingSats: missing,
        covered,
        vaultSats,
        vaultCanCover: missingSats(vaultSats, neededSats) === 0,
        canContinue: covered && ticked.length > 0,
    };
}

/**
 * The ticked capsules as the vault send lists them, in the vault's own order,
 * the way HotStorageVault's Capsules tab builds `capsulesData`.
 */
export function capsulesDataFor<T extends SelectableUtxo & { address?: string; amount?: number }>(
    utxo: readonly T[] | null | undefined,
    ids: readonly string[] | null | undefined,
): CapsuleData[] {
    return selectCapsules(utxo, ids).map((u) => ({
        id: outpointKey(u),
        value: u.value || u.amount || 0,
        address: u.address || '',
    }));
}

/** Tick or untick one capsule. */
export function toggleId(ids: readonly string[], id: string): string[] {
    return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/**
 * The vault's capsules in the order the Capsules tab shows them: oldest
 * first, then by outpoint, so the list does not reshuffle between loads.
 */
export function sortForPicker<T extends SelectableUtxo & { height?: number }>(utxo: readonly T[]): T[] {
    return [...utxo].sort(
        (a, b) => (a.height ?? 0) - (b.height ?? 0) || a.txid.localeCompare(b.txid) || a.vout - b.vout,
    );
}
