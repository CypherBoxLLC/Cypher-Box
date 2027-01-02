import useAuthStore from '@Cypher/stores/authStore';
import { ARK_VTXO_DUST_SATS, ESPLORA_URL } from './config';
import {
    ensureArkOnchainHandle,
    getArkOnchainHandle,
    getLastOnchainBalanceSats,
    getLastOnchainDeposits,
} from './walletHandle';
import { runBroadcastCall } from './indeterminate';
import { arkErrorText } from './networkFault';
import { forcedExitIdsFromStore } from './forcedExitGuard';
import {
    confirmedDeposits,
    depositsFromUtxos,
    parseInsufficientFunds,
    planReleaseRetry,
    releaseFeeSats,
} from './reserveRelease';
import loc from '../../../loc';

/**
 * Release the Bark Vault's on-chain wallet: send everything confirmed in it,
 * minus the network fee, to one address (the Hot Vault, resolved by the
 * caller).
 *
 * That wallet holds two kinds of money that are the same thing on-chain: the
 * Emergency Exit fee reserve the user built with "Add more", and a boarding
 * deposit below the server minimum (50,000 sats on ark.second.tech) that can
 * never become a VTXO. Both leave through here.
 *
 * The SDK (0.28.0) has no drain call, so the amount is `confirmed - fee` passed
 * to `send(addr, amount, feeRate)`. The fee is sized from the deposits the
 * release spends (`utxos()`, see ./reserveRelease), not a fixed size: the fixed
 * 150 vB this used to budget fit one deposit and never two, so a reserve topped
 * up even once could not be released. If BDK still asks for more than that,
 * the release retries once with the difference, but only when the difference
 * is smaller than the fee the user was shown.
 *
 * A release never runs during an Emergency Exit, the user's own or one bark
 * started: the exit pays its fees out of this wallet.
 */

// Fee-rate floor / fallback (sat/vB) when the esplora fee-estimate fetch fails
// (e.g. a Private DNS / NextDNS block on the host). A release isn't urgent, so
// a modest rate avoids both overpaying out of a small amount and broadcasting
// a never-confirming tx.
const FALLBACK_FEE_RATE_SAT_VB = 4;

export type ArkOnchainRecoverBlocked = 'exit-running' | 'confirming';

export type ArkOnchainRecoverEstimate = {
    /** Confirmed on-chain sats available to release. */
    confirmedSats: number;
    /** Confirmed deposits the release spends. Sizes the fee; shown when > 1. */
    depositCount: number;
    /** Sats still confirming. A release waits for them. */
    confirmingSats: number;
    /** Fee rate the release would use (sat/vB). */
    feeRateSatPerVb: number;
    /** On-chain fee for the release (sats), sized from `depositCount`. */
    feeSats: number;
    /** What lands at the destination after fee (sats); 0 if fee >= confirmed. */
    recoverableSats: number;
    /** False when recoverableSats <= dust (the fee eats the amount). */
    economical: boolean;
    /** Why a release cannot start right now, or null when it can. */
    blocked: ArkOnchainRecoverBlocked | null;
};

export type ArkOnchainRecoverResult =
    | {
          status: 'sent';
          txid: string;
          sentSats: number;
          feeSats: number;
          feeRateSatPerVb: number;
          /** True when BDK asked for more and the release resent with less. */
          retried: boolean;
      }
    | { status: 'already-cleared' };

/**
 * Look up a relaxed (~1hr) on-chain fee rate from the configured esplora host.
 * No new network host: ESPLORA_URL is already bark's esplora endpoint. Always
 * resolves (never throws); degrades toward faster confTargets, then the floor.
 */
async function fetchOnchainFeeRateSatPerVb(): Promise<number> {
    try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 4000);
        const res = await fetch(`${ESPLORA_URL}/fee-estimates`, { signal: controller.signal });
        clearTimeout(t);
        if (!res.ok) return FALLBACK_FEE_RATE_SAT_VB;
        const map = (await res.json()) as Record<string, number>;
        // esplora returns confTarget -> sat/vB (float). 6 ≈ 1hr; degrade to
        // faster targets if absent, then the hardcoded floor.
        const raw = Number(map?.['6'] ?? map?.['3'] ?? map?.['2'] ?? map?.['1']);
        if (!isFinite(raw) || raw <= 0) return FALLBACK_FEE_RATE_SAT_VB;
        return Math.max(1, Math.ceil(raw));
    } catch {
        return FALLBACK_FEE_RATE_SAT_VB;
    }
}

/** An exit is running: the user's own, or one bark started (forced). */
function exitRunning(): boolean {
    return useAuthStore.getState().arkExitInProgress === true || forcedExitIdsFromStore().size > 0;
}

/**
 * How many confirmed deposits hold `confirmedSats`.
 *
 * First choice is the list syncArkWallet read in the same tick as the balance
 * the UI shows, so the two agree. If that list is missing or out of step, read
 * the already-open handle (never spawn one here: spawning reads the Keychain
 * and can prompt for biometrics). If neither agrees with `confirmedSats`,
 * assume one deposit; the retry in recoverArkOnchainBoard covers one more.
 */
async function resolveDepositCount(confirmedSats: number): Promise<number> {
    const cached = confirmedDeposits(getLastOnchainDeposits());
    if (cached.count > 0 && cached.sats === confirmedSats) return cached.count;
    try {
        const onchain = getArkOnchainHandle();
        if (onchain && typeof onchain.utxos === 'function') {
            const fresh = confirmedDeposits(depositsFromUtxos(await onchain.utxos()));
            if (fresh.count > 0 && fresh.sats === confirmedSats) return fresh.count;
        }
    } catch (err) {
        console.warn('[Ark recover] utxos read failed (falling back):', (err as Error)?.message ?? String(err));
    }
    return Math.max(1, cached.count);
}

/**
 * Estimate a release for the confirm dialog: how much is held, from how many
 * deposits, the fee, what arrives, and whether a release can start now.
 *
 * `confirmedSats` is the value the screen is displaying
 * (arkBalanceDetail.onchainBoardingSats), so the estimate always matches what
 * the user sees. The balance is NOT re-read here: a direct onchain.balance()
 * races the sync/board pipeline and returns 0, which produced a false
 * "Nothing to recover" while the screen clearly showed funds.
 *
 * `destAddress` sizes the output; omitted, it is priced as the Hot Vault's.
 */
export async function estimateArkOnchainRecover(
    confirmedSats: number,
    destAddress?: string,
): Promise<ArkOnchainRecoverEstimate> {
    const confirmingSats = Math.max(0, getLastOnchainBalanceSats().pendingSats);
    const blocked: ArkOnchainRecoverBlocked | null = exitRunning()
        ? 'exit-running'
        : confirmingSats > 0
          ? 'confirming'
          : null;
    const depositCount = confirmedSats > 0 ? await resolveDepositCount(confirmedSats) : 0;
    const feeRateSatPerVb = await fetchOnchainFeeRateSatPerVb();
    const feeSats = releaseFeeSats(depositCount, feeRateSatPerVb, destAddress);
    const recoverableSats = Math.max(0, confirmedSats - feeSats);
    const economical = recoverableSats > ARK_VTXO_DUST_SATS;
    return {
        confirmedSats,
        depositCount,
        confirmingSats,
        feeRateSatPerVb,
        feeSats,
        recoverableSats,
        economical,
        blocked,
    };
}

/** The user-facing sentence for a release that cannot start, or null. */
export function arkOnchainRecoverBlockedMessage(est: ArkOnchainRecoverEstimate): string | null {
    if (est.blocked === 'exit-running') return loc.cypherbox.services.ark_recover.exit_running;
    if (est.blocked === 'confirming') {
        return String(
            loc.formatString(loc.cypherbox.services.ark_recover.wait_confirming, {
                sats: est.confirmingSats.toLocaleString(),
            }),
        );
    }
    return null;
}

/**
 * Send the amount the user confirmed in `est` to `destAddress`.
 *
 * What was shown is what is sent: `est.confirmedSats - est.feeSats`. The only
 * exception is BDK's own "X available of Y needed" refusal, which is retried
 * once with the gap removed when that gap is smaller than the fee shown. A
 * larger gap means the wallet holds less than the dialog said, so it stops
 * with a plain message instead of BDK's text. Every other error passes through
 * as runBroadcastCall shaped it.
 */
export async function recoverArkOnchainBoard(
    destAddress: string,
    est: ArkOnchainRecoverEstimate,
): Promise<ArkOnchainRecoverResult> {
    if (!destAddress || typeof destAddress !== 'string') {
        throw new Error(loc.cypherbox.services.ark_recover.no_address);
    }
    if (!est || est.confirmedSats <= 0) {
        return { status: 'already-cleared' };
    }
    // Checked again here, not only in the estimate: an exit may have started
    // while the confirm dialog was open, and it pays its fees from this wallet.
    if (exitRunning()) {
        throw new Error(loc.cypherbox.services.ark_recover.exit_running);
    }

    const rate = Math.max(1, Math.ceil(est.feeRateSatPerVb || FALLBACK_FEE_RATE_SAT_VB));
    const shownFeeSats = est.feeSats;
    let amount = est.confirmedSats - shownFeeSats;
    if (amount <= ARK_VTXO_DUST_SATS) {
        throw new Error(loc.cypherbox.services.ark_recover.too_small);
    }

    const onchain = await ensureArkOnchainHandle();
    // Sync the BDK wallet first so it knows every confirmed deposit: the
    // handle may be freshly spawned (fresh app launch) and unaware of them,
    // which would make send() fail with "insufficient funds".
    try {
        await onchain.sync();
    } catch (err) {
        console.warn('[Ark recover] pre-send onchain.sync failed (continuing):', err);
    }

    const sendOnce = (sats: number) =>
        runBroadcastCall(
            () => onchain.send(destAddress, BigInt(sats), BigInt(rate)),
            loc.cypherbox.services.indeterminate.what_release,
        );

    console.log(
        '[Ark recover] releasing', est.confirmedSats, 'sats from', est.depositCount,
        'deposit(s); fee', shownFeeSats, 'at', rate, 'sat/vB; sending', amount,
    );
    let txid: string;
    let retried = false;
    try {
        txid = await sendOnce(amount);
    } catch (err) {
        const refusal = parseInsufficientFunds(arkErrorText(err));
        if (!refusal) throw err;
        const plan = planReleaseRetry({
            amountSats: amount,
            shownFeeSats,
            availableSats: refusal.availableSats,
            neededSats: refusal.neededSats,
            dustSats: ARK_VTXO_DUST_SATS,
        });
        console.warn('[Ark recover] BDK refused:', refusal, 'plan:', plan);
        if (!plan.retry) {
            throw new Error(loc.cypherbox.services.ark_recover.fee_changed);
        }
        amount = plan.amountSats;
        retried = true;
        try {
            txid = await sendOnce(amount);
        } catch (err2) {
            if (parseInsufficientFunds(arkErrorText(err2))) {
                throw new Error(loc.cypherbox.services.ark_recover.fee_changed);
            }
            throw err2;
        }
    }
    console.log('[Ark recover] release broadcast, txid=', txid, retried ? '(after one retry)' : '');

    // Best-effort: pull the spend into BDK's local state so the next balance
    // read (useArkSync tick) shows the wallet cleared without waiting a full
    // sync cycle. Non-fatal: the send already succeeded.
    try {
        await onchain.sync();
    } catch (err) {
        console.warn('[Ark recover] post-send onchain.sync failed (non-fatal):', err);
    }

    // Every confirmed deposit is spent and the slack is below what a change
    // output costs, so everything not sent is the fee.
    return {
        status: 'sent',
        txid,
        sentSats: amount,
        feeSats: est.confirmedSats - amount,
        feeRateSatPerVb: rate,
        retried,
    };
}
