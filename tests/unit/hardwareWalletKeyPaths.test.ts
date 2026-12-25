/**
 * COLDCARD writes the account path with h (m/84h/0h/0h) in its Sparrow, Generic JSON and Electrum exports. The Cold
 * Vault kept it as it came, and bitcoinjs reads only ' as hardened: the transaction to sign named m/84/0/0/0/0, a key
 * the device doesn't have, so it couldn't sign. Balance and addresses come from the public key, so they looked right.
 *
 * Every key here is of the public BIP84 test phrase. The coldcardq fixtures are laid out as the exports of COLDCARD Q
 * firmware 1.5.3Q (shared/export.py).
 */

import fs from 'fs';
import path from 'path';
import * as bip39 from 'bip39';
import * as bitcoin from 'bitcoinjs-lib';
import BIP32Factory from 'bip32';

import ecc from '../../blue_modules/noble_ecc';
import { BlueURDecoder } from '../../blue_modules/ur';
import { WatchOnlyWallet } from '../../class';

const FIXTURES = path.resolve(__dirname, 'fixtures');
const read = (rel: string) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FINGERPRINT = '73c5da0a';
const ACCOUNT = "m/84'/0'/0'";
const XPUB = 'xpub6CatWdiZiodmUeTDp8LT5or8nmbKNcuyvz7WyksVFkKB4RHwCD3XyuvPEbvqAQY3rAPshWcMLoP2fMFMKHPJ4ZeZXYVUhLv1VMrjPC7PW6V';
const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
// the receive and change addresses BIP84 lists for the phrase
const RECEIVE = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const CHANGE = 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el';
const PAYEE = 'bc1qdamevhw3zwm0ajsmyh39x8ygf0jr0syadmzepn';

const device = BIP32Factory(ecc).fromSeed(bip39.mnemonicToSeedSync(PHRASE));

const importVault = (text: string): any => {
    const vault: any = new WatchOnlyWallet();
    vault.setSecret(text);
    vault.init();
    return vault;
};

/** What BlueApp does with a vault between two launches. */
const relaunch = (vault: any): any => {
    vault.prepareForSerialization();
    const loaded: any = WatchOnlyWallet.fromJson(JSON.stringify(vault));
    loaded.init();
    return loaded;
};

/** The unsigned transaction as the device gets it: written out and read back, so the paths are the bytes' own. */
const unsignedFrom = (vault: any): bitcoin.Psbt => {
    const txid = 'aa'.repeat(32);
    const utxos = [{ txid, txId: txid, vout: 0, value: 100_000, amount: 100_000, address: RECEIVE, confirmations: 1 }];
    const { psbt } = vault.createTransaction(utxos, [{ address: PAYEE, value: 60_000 }], 2, CHANGE);
    return bitcoin.Psbt.fromBase64(psbt.toBase64());
};

const expectDeviceCanSign = (vault: any) => {
    const psbt = unsignedFrom(vault);
    expect(psbt.data.inputs[0].bip32Derivation?.[0].path).toBe(`${ACCOUNT}/0/0`);
    expect(psbt.data.outputs[1].bip32Derivation?.[0].path).toBe(`${ACCOUNT}/1/0`);
    // signs only when the fingerprint is the device's and the path leads to the public key named with it
    expect(() => psbt.signInputHD(0, device as any)).not.toThrow();
    expect(psbt.validateSignaturesOfInput(0, (pubkey, hash, sig) => ecc.verify(hash, pubkey, sig))).toBe(true);
};

describe('a Cold Vault made from a COLDCARD Q export', () => {
    it.each([
        ['Sparrow and Generic JSON', 'coldcardq/generic-export.json'],
        ['Electrum', 'coldcardq/electrum-export.json'],
        ['Wasabi', 'coldcardq/new-wasabi.json'],
        ['descriptor', 'coldcardq/descriptor.txt'],
        ['Key Expression', 'coldcardq/key-expression.txt'],
    ])('%s: the device can sign what the vault makes', (_, fixture) => {
        const vault = importVault(read(fixture));
        expect(vault.getSecret()).toBe(ZPUB);
        expect(vault.getMasterFingerprintHex()).toBe(FINGERPRINT);
        expect(vault.getDerivationPath()).toBe(ACCOUNT);
        expect(vault._getExternalAddressByIndex(0)).toBe(RECEIVE);
        expectDeviceCanSign(vault);
        expectDeviceCanSign(relaunch(vault));
    });

    it('is the same vault whichever export it was made from', () => {
        const id = importVault(read('coldcardq/key-expression.txt')).getID();
        expect(importVault(read('coldcardq/generic-export.json')).getID()).toBe(id);
        expect(importVault(read('coldcardq/electrum-export.json')).getID()).toBe(id);
        expect(importVault(read('coldcardq/descriptor.txt')).getID()).toBe(id);
    });
});

describe('the other formats that carry a path', () => {
    it.each([
        ['AccountKeyPath with h', JSON.stringify({ ExtPubKey: ZPUB, MasterFingerprint: FINGERPRINT, AccountKeyPath: 'm/84h/0h/0h' })],
        ['AccountKeyPath with h and no m/', JSON.stringify({ ExtPubKey: ZPUB, MasterFingerprint: FINGERPRINT, AccountKeyPath: '84h/0h/0h' })],
        ["AccountKeyPath with '", JSON.stringify({ ExtPubKey: ZPUB, MasterFingerprint: FINGERPRINT, AccountKeyPath: "84'/0'/0'" })],
        ['key with its origin in capitals', `[${FINGERPRINT}/84H/0H/0H]${XPUB}`],
        ["descriptor without brackets, with '", `wpkh(${FINGERPRINT}/84'/0'/0'/${XPUB})`],
        ['descriptor without brackets, with h', `wpkh(${FINGERPRINT}/84h/0h/0h/${XPUB})`],
    ])('%s', (_, text) => {
        const vault = importVault(text);
        expect(vault.getSecret()).toBe(ZPUB);
        expect(vault.getDerivationPath()).toBe(ACCOUNT);
        expectDeviceCanSign(vault);
    });

    it('a JSON export without a path falls back to the BIP84 account, as before', () => {
        const json = JSON.parse(read('coldcardq/generic-export.json'));
        delete json.bip84.deriv;
        const vault = importVault(JSON.stringify(json));
        expect(vault.getSecret()).toBe(ZPUB);
        expect(vault.getDerivationPath()).toBe(ACCOUNT);
    });
});

describe('a Cold Vault saved before the fix', () => {
    // sha256 of 'watchOnly' + the zpub + m/84h/0h/0h: the ID the vault, its labels and its history are stored under
    const SAVED_ID = 'a1c25c0f1bbdd2c9133d104805d858dd3805a78fab94c2110bf631541b23fa82';

    /** The vault as earlier versions saved it: h in its own path and in the wallet inside it. */
    const savedVault = (): any => {
        const vault = importVault(ZPUB);
        vault.masterFingerprint = Buffer.from(FINGERPRINT, 'hex').readUInt32LE(0);
        vault._derivationPath = 'm/84h/0h/0h';
        vault._hdWalletInstance._derivationPath = 'm/84h/0h/0h';
        vault._hdWalletInstance.next_free_address_index = 7;
        vault.setLabel('My COLDCARD');
        return JSON.stringify(vault);
    };

    const load = (): any => {
        const vault: any = WatchOnlyWallet.fromJson(savedVault());
        vault.init();
        return vault;
    };

    it('makes transactions the device can sign', () => {
        const vault = load();
        expect(vault.getDerivationPath()).toBe(ACCOUNT);
        expectDeviceCanSign(vault);
    });

    it('keeps its ID, name and address count, on this launch and the next', () => {
        const vault = load();
        expect(vault.getID()).toBe(SAVED_ID);
        const next = relaunch(vault);
        expect(next.getID()).toBe(SAVED_ID);
        expect(next.getLabel()).toBe('My COLDCARD');
        expect(next.getNextFreeAddressIndex()).toBe(7);
        expectDeviceCanSign(next);
    });
});

/** The path, fingerprint and ID each of these had before the fix: same vault, found again under the same ID. */
describe('what other devices and apps export imports as it did', () => {
    const sparrowOutput = () => {
        const decoder = new BlueURDecoder();
        decoder.receivePart(
            'UR:CRYPTO-OUTPUT/TAADMWTAADDLOLAOWKAXHDCLAXINTOCTFTNNIERONTNYGALYEMAAWPHDAXDIEOWPJEGHKPGMKERHIABDTBLUBNMUMWAAHDCXFHSNBGTSGWSWPTDWVTDIHYHNHPLBBSJEOLSNFZBDIYJLTTPFIMEYTEECKTGSBZBDAHTAADEHOEADAEAOAEAMTAADDYOTADLNCSGHYKAEYKAEYKAOCYFNLBCYGMAXAXAYCYSRRTSPGADLMKBGTD',
        );
        return decoder.toString();
    };

    it.each<[string, () => string, string, string, string]>([
        ["Passport, and COLDCARD before 2024 (JSON with ')", () => read('coldcardmk4/sparrow-export.json'), '086ee178', "m/84'/0'/0'", 'ee0ecfca7768e93bb9f0f039a06310aab99626973695fd14345b6693a9f50f44'],
        ['Wasabi JSON', () => read('coldcardmk4/new-wasabi.json'), '086ee178', "m/84'/0'/0'", '597be523e14e85ef11f9fa83875a6ed43fb3d8cb327983af09669e440bfa4a1c'],
        ['descriptor with h', () => read('coldcardmk4/descriptor.txt'), '086ee178', "m/84'/0'/0'", 'ee0ecfca7768e93bb9f0f039a06310aab99626973695fd14345b6693a9f50f44'],
        ["Jade: descriptor with '", () => `wpkh([${FINGERPRINT}/84'/0'/0']${XPUB}/0/*)`, '73c5da0a', "m/84'/0'/0'", '2f5cfe9f2035a5dc7106913ded2d7a3ca0b87510633cb926a3346f4df2a970fe'],
        ['SeedSigner: key with its origin', () => `[${FINGERPRINT}/84h/0h/0h]${XPUB}`, '73c5da0a', "m/84'/0'/0'", '2f5cfe9f2035a5dc7106913ded2d7a3ca0b87510633cb926a3346f4df2a970fe'],
        ['Keystone: JSON with AccountKeyPath', () => read('skeleton-cobo.txt'), '5271c071', "m/84'/0'/0'", '8aa00e9475cf20e0aa037133d7517b51ab93f4fa9963872fc4eaa0f401839c54'],
        ['Electrum, account 1', () => read('skeleton-electrum.txt'), '168dd603', "m/84'/0'/1'", '3ac8a008372bce55aaeea516e6f150246ed0082ae9c7a443ad8e2f5f71c0eb2b'],
        ['Sparrow: crypto-output QR code', sparrowOutput, '3c7f1a52', "m/84'/0'/0'", '769ea1eeecb457946fa6d647d3ab90875aca1a779f274df4d6dce45aed513a6f'],
        ['bare zpub', () => ZPUB, '00000000', "m/84'/0'/0'", '2f5cfe9f2035a5dc7106913ded2d7a3ca0b87510633cb926a3346f4df2a970fe'],
    ])('%s', (_, text, fingerprint, account, id) => {
        const vault = importVault(text());
        expect(vault.getMasterFingerprintHex()).toBe(fingerprint);
        expect(vault.getDerivationPath()).toBe(account);
        expect(vault.getID()).toBe(id);
    });
});
