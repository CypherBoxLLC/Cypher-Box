/**
 * The CoinOS account's balance in sats, read from GET /me as the Home
 * screen reads it. The app keeps no store of it, so a sale asks CoinOS at
 * the moment it needs the figure.
 *
 * Null when the account cannot be read (signed out, offline, or an answer
 * with no balance), which the sale screens take as "unknown" rather than
 * as nothing: CoinOS itself refuses a payment it cannot cover, and that
 * refusal names the figures (see the CoinOS rail).
 */
import { getMe } from "@Cypher/api/coinOSApis";

export async function coinosSpendableSats(): Promise<number | null> {
    try {
        const me = (await getMe()) as { balance?: unknown } | null;
        const balance = Number(me?.balance);
        return me && Number.isFinite(balance) && balance >= 0 ? Math.floor(balance) : null;
    } catch {
        return null;
    }
}
