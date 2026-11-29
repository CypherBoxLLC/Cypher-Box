/* global jest, describe, it, expect, beforeEach */
/**
 * Knowing an Electrum server again (blue_modules/electrumServerIdentity.js).
 *
 * A server with a certificate from a public authority is known by that. A server with a self-signed certificate, which
 * is most community servers and most people's own nodes, is known by its public key: remembered the first time, compared
 * ever after, and replaced only on the user's say-so. These are the rules that decide which certificate check a
 * connection gets and whether the server that answered is the one meant.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const crypto = require('crypto');
const {
  CA,
  ELECTRUM_SERVER_IDENTITIES,
  ServerIdentityError,
  validationModes,
  verifyServerIdentity,
  getServerIdentity,
  saveServerIdentity,
  forgetServerIdentities,
  isRememberedByKey,
  pubkeyFingerprint,
} = require('../../blue_modules/electrumServerIdentity');

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// a server's key, the two ways the phones report it: Android wrapped in a SubjectPublicKeyInfo, iOS bare
function rsaKey(modulusLength = 2048) {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength });
  return {
    android: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    ios: publicKey.export({ type: 'pkcs1', format: 'der' }).toString('base64'),
    bare: publicKey.export({ type: 'pkcs1', format: 'der' }),
  };
}
function ecKey(namedCurve = 'P-256') {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  return {
    android: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    ios: point.toString('base64'),
    bare: point,
  };
}

// a connected client whose server shows this key
const showing = pubkey => ({ getPeerCertificate: jest.fn(async () => (pubkey === undefined ? null : { pubkey })) });

const HOST = 'node.example';
const PORT = '50002';
const KEY_A = ecKey();
const KEY_B = ecKey();

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('the fingerprint a server is remembered by', () => {
  it.each([
    ['RSA 2048', () => rsaKey(2048)],
    ['RSA 4096', () => rsaKey(4096)],
    ['EC P-256', () => ecKey('P-256')],
    ['EC P-384', () => ecKey('P-384')],
  ])('is the same on Android and iOS, and is the SHA-256 of the bare key (%s)', (_, make) => {
    const key = make();
    expect(pubkeyFingerprint(key.android)).toBe(sha256(key.bare));
    expect(pubkeyFingerprint(key.ios)).toBe(sha256(key.bare));
    // node hands over bytes rather than base64
    expect(pubkeyFingerprint(Buffer.from(key.android, 'base64'))).toBe(sha256(key.bare));
  });

  it('differs between two keys', () => {
    expect(pubkeyFingerprint(KEY_A.android)).not.toBe(pubkeyFingerprint(KEY_B.android));
  });

  it('takes bytes that are no key at all as they are, without throwing', () => {
    for (const bytes of [
      Buffer.from([]),
      Buffer.from([0x30]),
      Buffer.from([0x30, 0x82, 0xff, 0xff, 0x30, 0x81]),
      Buffer.from('not a key'),
    ]) {
      expect(pubkeyFingerprint(bytes)).toBe(sha256(bytes));
    }
  });
});

describe('which certificate checks a server gets', () => {
  it('a built-in server: the regular check only, whatever is remembered', async () => {
    expect(await validationModes('electrum.blockstream.info', PORT, { builtIn: true })).toEqual([true]);
    await saveServerIdentity('electrum.blockstream.info', PORT, pubkeyFingerprint(KEY_A.android));
    expect(await validationModes('electrum.blockstream.info', PORT, { builtIn: true })).toEqual([true]);
    expect(await validationModes('electrum.blockstream.info', PORT, { builtIn: true, userChoice: true })).toEqual([true]);
  });

  it('a server never met: the regular check, then none at the socket', async () => {
    expect(await validationModes(HOST, PORT)).toEqual([true, false]);
    expect(await validationModes(HOST, PORT, { userChoice: true })).toEqual([true, false]);
  });

  it("a server that passed the regular check: that check only, the user's say-so included", async () => {
    await saveServerIdentity(HOST, PORT, CA);
    expect(await validationModes(HOST, PORT)).toEqual([true]);
    expect(await validationModes(HOST, PORT, { userChoice: true })).toEqual([true]);
  });

  it('a server known by its key: no check at the socket, until the user says to trust what it shows now', async () => {
    await saveServerIdentity(HOST, PORT, pubkeyFingerprint(KEY_A.android));
    expect(await validationModes(HOST, PORT)).toEqual([false]);
    expect(await validationModes(HOST, PORT, { userChoice: true })).toEqual([true, false]);
  });

  it('is remembered per host and port, whatever the case of the host', async () => {
    await saveServerIdentity('Node.Example', PORT, CA);
    expect(await validationModes('node.example', PORT)).toEqual([true]);
    expect(await validationModes(' NODE.example ', PORT)).toEqual([true]);
    expect(await validationModes('node.example', '50003')).toEqual([true, false]);
    expect(await validationModes('other.example', PORT)).toEqual([true, false]);
  });
});

describe('whether the server that answered is the one meant', () => {
  it('a server that passed the regular check is remembered as such, and its key is not looked at', async () => {
    const client = showing(KEY_A.android);
    await verifyServerIdentity(client, HOST, PORT, true);
    expect(await getServerIdentity(HOST, PORT)).toBe(CA);
    expect(await isRememberedByKey(HOST, PORT)).toBe(false);
    expect(client.getPeerCertificate).not.toHaveBeenCalled();
  });

  it('nothing is remembered about a built-in server', async () => {
    await verifyServerIdentity(showing(KEY_A.android), 'electrum.acinq.co', PORT, true, { builtIn: true });
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });

  it("a self-signed server's key is remembered the first time", async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    expect(await getServerIdentity(HOST, PORT)).toBe(pubkeyFingerprint(KEY_A.android));
    expect(await isRememberedByKey(HOST, PORT)).toBe(true);
  });

  it('the same key passes ever after, also as the other platform reports it', async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    await expect(verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false)).resolves.toBeUndefined();
    await expect(verifyServerIdentity(showing(KEY_A.ios), HOST, PORT, false)).resolves.toBeUndefined();
  });

  it('another key is refused, with both keys for the user to decide on, and the one remembered stays', async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);

    const refused = await verifyServerIdentity(showing(KEY_B.android), HOST, PORT, false).catch(e => e);

    expect(refused).toBeInstanceOf(ServerIdentityError);
    expect(refused.change).toEqual({
      host: HOST,
      port: PORT,
      savedPubkey: pubkeyFingerprint(KEY_A.android),
      newPubkey: pubkeyFingerprint(KEY_B.android),
    });
    expect(await getServerIdentity(HOST, PORT)).toBe(pubkeyFingerprint(KEY_A.android));
  });

  it('another key is taken once the user has said to trust it', async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    await verifyServerIdentity(showing(KEY_B.android), HOST, PORT, false, { userChoice: true });
    expect(await getServerIdentity(HOST, PORT)).toBe(pubkeyFingerprint(KEY_B.android));
  });

  it('a server whose key cannot be read is refused, and nothing is remembered', async () => {
    for (const client of [showing(undefined), showing(''), { getPeerCertificate: async () => ({}) }]) {
      const refused = await verifyServerIdentity(client, HOST, PORT, false).catch(e => e);
      expect(refused).toBeInstanceOf(ServerIdentityError);
      expect(refused.change).toBeUndefined();
    }
    const failing = {
      getPeerCertificate: async () => {
        throw new Error('Client not found');
      },
    };
    await expect(verifyServerIdentity(failing, HOST, PORT, false)).rejects.toBeInstanceOf(ServerIdentityError);
    expect(await getServerIdentity(HOST, PORT)).toBeUndefined();
  });

  it("a server that passed the regular check before is never taken by its key, the user's say-so included", async () => {
    await saveServerIdentity(HOST, PORT, CA);
    for (const options of [{}, { userChoice: true }]) {
      const refused = await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false, options).catch(e => e);
      expect(refused).toBeInstanceOf(ServerIdentityError);
      expect(refused.change).toBeUndefined();
    }
    expect(await getServerIdentity(HOST, PORT)).toBe(CA);
  });

  it('a built-in server is never taken by its key', async () => {
    for (const options of [{ builtIn: true }, { builtIn: true, userChoice: true }]) {
      await expect(verifyServerIdentity(showing(KEY_A.android), 'electrum.acinq.co', PORT, false, options)).rejects.toBeInstanceOf(
        ServerIdentityError,
      );
    }
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });

  it('a self-signed server that gets a proper certificate later still has to show its key, until the user trusts the new one', async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    // by itself the app keeps comparing the key
    expect(await validationModes(HOST, PORT)).toEqual([false]);
    // trusted anew by the user, it passes the regular check and is held to it from then on
    expect(await validationModes(HOST, PORT, { userChoice: true })).toEqual([true, false]);
    await verifyServerIdentity(showing(KEY_B.android), HOST, PORT, true, { userChoice: true });
    expect(await getServerIdentity(HOST, PORT)).toBe(CA);
    expect(await validationModes(HOST, PORT)).toEqual([true]);
  });
});

describe('what is remembered', () => {
  it('one server does not touch another', async () => {
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    await verifyServerIdentity(showing(KEY_B.android), 'other.example', PORT, false);
    await verifyServerIdentity(showing(KEY_B.android), HOST, '50003', true);
    expect(JSON.parse(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES))).toEqual({
      'node.example:50002': pubkeyFingerprint(KEY_A.android),
      'other.example:50002': pubkeyFingerprint(KEY_B.android),
      'node.example:50003': CA,
    });
  });

  it('forgetting meets every server as new', async () => {
    await saveServerIdentity(HOST, PORT, CA);
    await saveServerIdentity('other.example', PORT, pubkeyFingerprint(KEY_A.android));
    await forgetServerIdentities();
    expect(await validationModes(HOST, PORT)).toEqual([true, false]);
    expect(await validationModes('other.example', PORT)).toEqual([true, false]);
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });

  it.each([['not json'], ['[]'], ['null'], ['"text"'], ['7']])('storage that cannot be read (%s) locks nobody out', async stored => {
    await AsyncStorage.setItem(ELECTRUM_SERVER_IDENTITIES, stored);
    expect(await validationModes(HOST, PORT)).toEqual([true, false]);
    await verifyServerIdentity(showing(KEY_A.android), HOST, PORT, false);
    expect(await getServerIdentity(HOST, PORT)).toBe(pubkeyFingerprint(KEY_A.android));
  });
});
