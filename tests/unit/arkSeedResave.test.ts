/**
 * When the gated Ark seed entry is gone for good (iOS deletes it when the
 * passcode is turned off; Android loses its key when the screen lock is
 * removed), the vault reopens from the background copy. The seed must then
 * be saved back behind the gate, or Show seed phrase, export, Delete and
 * biometric recovery keep reporting no seed while the vault itself works.
 *
 * It must NOT be rewritten when the prompt was cancelled or failed, or when the
 * read failed for any other reason: the entry may still be fine there.
 */

jest.mock('react-native-keychain', () => ({
    getGenericPassword: jest.fn(),
    resetGenericPassword: jest.fn(),
}));
jest.mock('react-native-fs', () => ({ exists: jest.fn() }));
jest.mock('../../src/services/ark/backgroundKeychain', () => ({
    readBackgroundArkSeed: jest.fn(),
    seedOnDeviceConsented: jest.fn(),
}));
jest.mock('../../src/services/ark/seedKeychain', () => ({ saveArkSeedToKeychain: jest.fn() }));
jest.mock('../../src/services/ark/walletHandle', () => ({
    cacheArkMnemonicForReopen: jest.fn(),
    getArkWalletHandle: jest.fn(() => null),
    getCachedArkMnemonic: jest.fn(() => null),
    openArkWallet: jest.fn(),
}));
jest.mock('../../src/services/ark/config', () => ({ ESPLORA_URLS_BARK: ['https://esplora.example'] }));
jest.mock('../../src/services/ark/esploraProviders', () => ({
    chooseEsploraProvider: jest.fn(() => ({ url: 'https://esplora.example' })),
    classifyEsploraFailure: jest.fn(() => 'other'),
    ESPLORA_OPEN_ATTEMPTS: 1,
}));
jest.mock('../../src/services/ark/esploraHealth', () => ({
    getEsploraHealth: jest.fn(() => ({})),
    noteEsploraFailure: jest.fn(),
}));
jest.mock('../../src/services/ark/datadir', () => ({ ARK_DATADIR: '/data/bark' }));
jest.mock('../../loc', () => ({ __esModule: true, default: { cypherbox: { services: { ark_exit: {} } } } }));

import * as Keychain from 'react-native-keychain';
import RNFS from 'react-native-fs';
import { readBackgroundArkSeed, seedOnDeviceConsented } from '../../src/services/ark/backgroundKeychain';
import { saveArkSeedToKeychain } from '../../src/services/ark/seedKeychain';
import { openArkWallet } from '../../src/services/ark/walletHandle';
import {
    ARK_SEED_KEYCHAIN_SERVICE,
    arkPrimarySeedLost,
    resaveLostArkSeed,
} from '../../src/services/ark/seedResolve';
import { restoreArkWalletFromDisk } from '../../src/services/ark/restore';

const getGenericPassword = Keychain.getGenericPassword as unknown as jest.Mock;
const resetGenericPassword = Keychain.resetGenericPassword as unknown as jest.Mock;
const readBg = readBackgroundArkSeed as unknown as jest.Mock;
const consented = seedOnDeviceConsented as unknown as jest.Mock;
const save = saveArkSeedToKeychain as unknown as jest.Mock;
const open = openArkWallet as unknown as jest.Mock;
const exists = (RNFS as any).exists as jest.Mock;

const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// The rejection shapes react-native-keychain 8.1.2 produces.
function nativeError(code: string, message: string): Error {
    const e = new Error(message) as Error & { code: string };
    e.code = code;
    return e;
}
const IOS_CANCEL = () => nativeError('-128', 'User canceled the operation.');
const IOS_AUTH_FAILED = () => nativeError('-25293', 'The user name or passphrase you entered is not correct.');
const IOS_BACKGROUND = () => nativeError('-25308', 'User interaction is not allowed.');
const ANDROID_CANCEL = () => nativeError('E_CRYPTO_FAILED', 'code: 13, msg: Cancel');
const ANDROID_LOCKOUT = () => nativeError('E_CRYPTO_FAILED', 'code: 7, msg: Too many attempts. Try again later.');
const ANDROID_INVALIDATED = () => nativeError('E_CRYPTO_FAILED', 'Wrapped error: Key permanently invalidated');
// Screen lock removed and set again: the read prompts, succeeds, then cannot decrypt.
const ANDROID_LOCK_REMOVED = () => nativeError('E_CRYPTO_FAILED', 'Wrapped error: javax.crypto.IllegalBlockSizeException');
const ANDROID_LOCK_REMOVED_PADDING = () => nativeError('E_CRYPTO_FAILED', 'Wrapped error: javax.crypto.BadPaddingException');

beforeEach(() => {
    jest.clearAllMocks();
    exists.mockResolvedValue(true);
    consented.mockReturnValue(true);
    resetGenericPassword.mockResolvedValue(true);
    save.mockResolvedValue({ ok: true });
    open.mockResolvedValue({});
});

describe('arkPrimarySeedLost', () => {
    const fromBackup = (primaryError?: Error) => ({ seed: SEED, recoveredFromBackup: true, primaryError });

    it('is true when the gated entry resolved with nothing (iOS passcode turned off)', () => {
        expect(arkPrimarySeedLost(fromBackup())).toBe(true);
    });

    it('is true when Android reports the key permanently invalidated', () => {
        expect(arkPrimarySeedLost(fromBackup(ANDROID_INVALIDATED()))).toBe(true);
    });

    it.each([
        ['IllegalBlockSizeException', ANDROID_LOCK_REMOVED],
        ['BadPaddingException', ANDROID_LOCK_REMOVED_PADDING],
    ])('is true when Android cannot decrypt the entry after the screen lock was removed (%s)', (_label, make) => {
        expect(arkPrimarySeedLost(fromBackup(make()))).toBe(true);
    });

    it.each([
        ['iOS cancel', IOS_CANCEL],
        ['iOS failed authentication', IOS_AUTH_FAILED],
        ['iOS read while in the background', IOS_BACKGROUND],
        ['Android cancel', ANDROID_CANCEL],
        ['Android lockout', ANDROID_LOCKOUT],
        ['an unknown keystore fault', () => new Error('KeyStoreException')],
    ])('is false for %s', (_label, make) => {
        expect(arkPrimarySeedLost(fromBackup(make()))).toBe(false);
    });

    it('is false when the gated entry was read normally', () => {
        expect(arkPrimarySeedLost({ seed: SEED, recoveredFromBackup: false })).toBe(false);
    });

    it('is false when no seed was found at all', () => {
        expect(arkPrimarySeedLost({ seed: null, recoveredFromBackup: false })).toBe(false);
    });
});

describe('resaveLostArkSeed', () => {
    it('removes the stale entry, then writes the seed through the gated save', async () => {
        await resaveLostArkSeed(SEED);

        expect(resetGenericPassword).toHaveBeenCalledWith({ service: ARK_SEED_KEYCHAIN_SERVICE });
        expect(save).toHaveBeenCalledWith(SEED);
        expect(resetGenericPassword.mock.invocationCallOrder[0]).toBeLessThan(save.mock.invocationCallOrder[0]);
    });

    it('touches nothing when the user did not keep the seed on this device', async () => {
        consented.mockReturnValue(false);

        await resaveLostArkSeed(SEED);

        expect(resetGenericPassword).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('does not throw when the write fails (iPhone with no passcode) or the save rejects', async () => {
        save.mockResolvedValueOnce({ ok: false, kind: 'error', reason: 'no passcode' });
        await expect(resaveLostArkSeed(SEED)).resolves.toBeUndefined();

        save.mockRejectedValueOnce(new Error('boom'));
        resetGenericPassword.mockRejectedValueOnce(new Error('absent'));
        await expect(resaveLostArkSeed(SEED)).resolves.toBeUndefined();
    });
});

describe('restoreArkWalletFromDisk saves a lost seed back', () => {
    it('iOS passcode turned off: reopens from the background copy and saves the seed back', async () => {
        getGenericPassword.mockResolvedValue(false);
        readBg.mockResolvedValue(SEED);

        const result = await restoreArkWalletFromDisk();

        expect(result).toEqual({ restored: true });
        expect(save).toHaveBeenCalledWith(SEED);
    });

    it.each([
        ['Android screen lock removed', ANDROID_LOCK_REMOVED],
        ['Android key permanently invalidated', ANDROID_INVALIDATED],
    ])('%s: reopens from the background copy and saves the seed back', async (_label, make) => {
        getGenericPassword.mockRejectedValue(make());
        readBg.mockResolvedValue(SEED);

        const result = await restoreArkWalletFromDisk();

        expect(result).toEqual({ restored: true });
        expect(resetGenericPassword).toHaveBeenCalledWith({ service: ARK_SEED_KEYCHAIN_SERVICE });
        expect(save).toHaveBeenCalledWith(SEED);
    });

    it.each([
        ['iOS cancel', IOS_CANCEL],
        ['Android cancel', ANDROID_CANCEL],
        ['Android lockout', ANDROID_LOCKOUT],
        ['an unknown keystore fault', () => new Error('KeyStoreException')],
    ])('leaves the gated entry alone after %s', async (_label, make) => {
        getGenericPassword.mockRejectedValue(make());
        readBg.mockResolvedValue(SEED);

        await restoreArkWalletFromDisk();

        expect(resetGenericPassword).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });

    it('never writes when the open fails, since the seed is then not proven to be this vault\'s', async () => {
        getGenericPassword.mockResolvedValue(false);
        readBg.mockResolvedValue(SEED);
        open.mockRejectedValue(new Error('BarkError.Internal: seed does not match'));

        const result = await restoreArkWalletFromDisk();

        expect(result).toMatchObject({ restored: false, reason: 'open-failed' });
        expect(save).not.toHaveBeenCalled();
    });

    it('never writes when the gated entry was read normally', async () => {
        getGenericPassword.mockResolvedValue({ password: SEED });

        const result = await restoreArkWalletFromDisk();

        expect(result).toEqual({ restored: true });
        expect(readBg).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
    });
});
