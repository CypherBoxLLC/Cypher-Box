/**
 * The Strike account's bitcoin balance in sats, from the balances the Home
 * screen keeps in the auth store after sign-in (`strikeUser`: index 0 is the
 * BTC balance, index 1 the fiat one; `available` is in bitcoin).
 *
 * Zero when there is no bitcoin balance to read, which keeps Strike out of
 * the sale picker rather than offering a sale it cannot pay.
 */
export function strikeBitcoinSats(strikeUser: unknown): number {
    const balances = Array.isArray(strikeUser) ? (strikeUser as { currency?: unknown; available?: unknown }[]) : [];
    const btc = balances.find(b => b && b.currency === 'BTC') ?? balances[0];
    const available = Number(btc?.available);
    if (!btc || btc.currency !== 'BTC' || !Number.isFinite(available) || available <= 0) return 0;
    return Math.floor(available * 1e8);
}
