import type { OnchainWalletInterface } from '@secondts/bark-react-native';

export type ArkOnchainRestoreScanOutcome = 'scanned' | 'failed' | 'no-handle';

/**
 * One full scan of the vault's on-chain (BDK) wallet after a restore from seed.
 *
 * bark's recovery open (`WalletOpenArgs.skipRecovery = false`) rebuilds VTXOs
 * only. It never scans the on-chain wallet. A seed restore starts that wallet
 * with no local state, and its `sync` only queries addresses this install has
 * revealed, so coins a previous install received stay invisible: the Emergency
 * Exit fee reserve, or a deposit too small to board. The exit fee wallet then
 * reads 0 and Emergency Exit asks to be funded a second time.
 *
 * `initialScan` is the SDK's "run once after restoring from a mnemonic": a
 * gap-limited full scan on esplora (the birthday height is ignored there),
 * persisted to the datadir, after which every normal `sync` covers the
 * addresses it found.
 *
 * Seed restores only. A brand-new seed has nothing on chain, and a normal open
 * or a .cbark restore already carries the on-chain wallet's database.
 *
 * Best-effort: the vault is already open when this runs, so a failed scan
 * (esplora rate limit or bot-block) leaves the wallet as it was before this
 * existed and must never fail the recovery.
 *
 * Kept out of walletHandle.ts on purpose: it logs, and that file handles the
 * mnemonic.
 */
export async function scanArkOnchainAfterSeedRestore(
    onchain: OnchainWalletInterface | null,
): Promise<ArkOnchainRestoreScanOutcome> {
    if (!onchain) return 'no-handle';
    try {
        await onchain.initialScan(undefined);
        return 'scanned';
    } catch (err) {
        console.warn(
            '[Ark recover] on-chain initial scan failed; on-chain coins from a previous install may stay hidden:',
            (err as Error)?.message ?? String(err),
        );
        return 'failed';
    }
}
