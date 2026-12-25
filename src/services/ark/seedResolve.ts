import * as Keychain from 'react-native-keychain';

import { readBackgroundArkSeed, seedOnDeviceConsented } from './backgroundKeychain';
import { saveArkSeedToKeychain } from './seedKeychain';

/**
 * The biometry-gated primary Ark seed entry. MUST stay in sync with
 * seedKeychain.ts / restore.ts / walletHandle.ts / recover.ts.
 */
export const ARK_SEED_KEYCHAIN_SERVICE = 'ark-seed-phrase';

export interface ResolvedArkSeed {
    /** the mnemonic, or null when neither entry yields one */
    seed: string | null;
    /** true when the primary entry was gone/unreadable and the non-gated background copy was used */
    recoveredFromBackup: boolean;
    /** the error the primary read threw, if any, kept for the caller's reason/telemetry */
    primaryError?: Error;
}

/**
 * The seed to reopen the saved Ark wallet with.
 *
 * The primary entry (seedKeychain.ts) is biometry-gated and device-bound
 * (WHEN_PASSCODE_SET_THIS_DEVICE_ONLY). iOS deletes it the moment the device
 * passcode is removed, it never migrates to a new device, and a keystore/TEE
 * fault makes the read throw. When it is gone or unreadable we fall back to the
 * non-gated background-refresh copy (backgroundKeychain.ts,
 * AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY), which holds the SAME seed, is written
 * only with the user's recorded on-device-seed consent, and is already readable
 * without a prompt by design (the background refresh worker reads it that way).
 *
 * Reading it here to reopen the user's OWN wallet exposes nothing the
 * background worker could not already read, and it is the difference between
 * silently reopening and routing the user to a destructive Reset while a
 * readable copy of their seed sits on the device. When the primary IS readable
 * it is always preferred, so the biometric gate still governs the normal path.
 *
 * Returns seed: null only when neither entry yields a mnemonic.
 */
export async function resolveArkSeedForRestore(): Promise<ResolvedArkSeed> {
    let primaryError: Error | undefined;
    try {
        const creds = await Keychain.getGenericPassword({ service: ARK_SEED_KEYCHAIN_SERVICE });
        if (creds && creds.password) {
            return { seed: creds.password, recoveredFromBackup: false };
        }
    } catch (err) {
        primaryError = err as Error;
    }

    let background: string | null = null;
    try {
        background = await readBackgroundArkSeed();
    } catch (_) {
        background = null;
    }
    if (background) {
        return { seed: background, recoveredFromBackup: true, primaryError };
    }

    return { seed: null, recoveredFromBackup: false, primaryError };
}

/**
 * Whether the gated entry is gone for good, as opposed to declined or briefly
 * unreadable.
 *
 * The ways it is lost, all of which leave the vault running on the background
 * copy alone:
 *   - the read resolves with nothing: iOS deleted the entry because the device
 *     passcode was turned off (even briefly), and turning it back on does not
 *     bring it back;
 *   - Android can no longer decrypt it. Removing the screen lock deletes the
 *     entry's key; react-native-keychain then makes a new key under the same
 *     name on the next read, so the prompt appears and succeeds, and the
 *     decrypt fails (IllegalBlockSizeException, or BadPaddingException on some
 *     keystores) on that read and every later one. Setting a lock again does
 *     not bring the old key back. Enrolling a new fingerprint does NOT do this:
 *     the key accepts any unlock from the last few seconds, so it survives.
 *   - Android throws KeyPermanentlyInvalidatedException ("Key permanently
 *     invalidated", wrapped by react-native-keychain): kept for keys that are
 *     bound to the enrolled biometrics.
 *
 * Everything else is NOT lost: a cancelled or failed prompt (iOS -128 /
 * -25293, Android "code: N, msg: ..."), a read attempted while the app is in
 * the background, any other keystore fault. The entry may still be fine there,
 * so it must not be touched.
 */
export function arkPrimarySeedLost(resolved: ResolvedArkSeed): boolean {
    if (!resolved.recoveredFromBackup || !resolved.seed) return false;
    if (!resolved.primaryError) return true;
    return /permanently invalidated|KeyPermanentlyInvalidated|IllegalBlockSizeException|BadPaddingException/i.test(
        resolved.primaryError.message ?? '',
    );
}

/**
 * Put the seed back in the gated entry after the vault reopened without it.
 *
 * Without this the vault keeps working from the background copy, but every
 * action that reads the gated entry (Show seed phrase, the manual backup
 * export, Delete, recovering with Face ID / fingerprint after a reinstall)
 * reports that there is no seed, and the background copy itself is dropped
 * once the vault is empty. Nothing else ever writes the gated entry again.
 *
 * Call ONLY with a seed that has just opened this vault's datadir, so it is
 * this vault's seed, and only when arkPrimarySeedLost() says the entry is gone.
 * Skipped unless the user chose to keep the seed on this device.
 *
 * The stale entry is removed first: on Android a write to an existing entry
 * reuses its key pair, so writing over an invalidated key would store the seed
 * where it still cannot be read. saveArkSeedToKeychain keeps the gate rules (it
 * refuses to leave a copy that is not bound to a strong biometric). Best-effort:
 * on an iPhone with no passcode the write fails and is retried at the next
 * launch.
 */
export async function resaveLostArkSeed(seed: string): Promise<void> {
    if (!seed || !seedOnDeviceConsented()) return;
    try {
        await Keychain.resetGenericPassword({ service: ARK_SEED_KEYCHAIN_SERVICE });
    } catch (_) {
        // Already absent. The write below is what matters.
    }
    try {
        const result = await saveArkSeedToKeychain(seed);
        if (!result.ok) {
            console.warn('[Ark] could not save the seed back to its gated entry:', result.kind);
        }
    } catch (err: any) {
        console.warn('[Ark] could not save the seed back to its gated entry:', err?.message ?? err);
    }
}
