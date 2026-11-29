/* global jest, describe, it, expect, beforeEach, afterEach */
/**
 * What BlueElectrum does when a server's certificate is refused, and with the built-in servers' new names.
 *
 * Every connection checks who the server is (GuardedElectrumClient, electrumServerIdentity.js). A built-in server has to
 * show a certificate from a public authority, always; one saved under a name its certificate no longer carries is moved
 * to the new name. A server the user saved may show a self-signed certificate, as most community servers and people's
 * own nodes do: it is then known by its public key, remembered the first time and compared ever after, and a server
 * showing another key is asked nothing until the user decides. A server that showed a certificate from a public
 * authority before is held to that. When the built-in servers' certificates are refused, that is someone on the network
 * posing as them, and the user is told that. A server that is merely down is retried as before. The settings screen's
 * test tells a refused certificate apart from a dead server.
 *
 * The real electrum-client runs here over sockets that go nowhere: `global.tls` is swapped for one that answers like an
 * Electrum server, or fails the handshake with the message a phone's TLS socket gives.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { EventEmitter } from 'events';
import loc from '../../loc';

// tests/setupAfterEnv.js keeps unit suites from building an Electrum client; this one has no network
jest.unmock('electrum-client');
jest.unmock('../../blue_modules/BlueElectrum');
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
// BlueElectrum shows no network alert while the app has no wallet (its hasNoWallets guard looks again later instead);
// these tests are about what the alert says, so they run with a wallet present
jest.mock('../../BlueApp', () => ({ getWallets: () => [{}] }));

const BlueElectrum = require('../../blue_modules/BlueElectrum');
const {
  CA,
  ELECTRUM_SERVER_IDENTITIES,
  getServerIdentity,
  saveServerIdentity,
  pubkeyFingerprint,
} = require('../../blue_modules/electrumServerIdentity');

// what react-native-tcp-socket hands JS when the handshake fails
const ANDROID_SELF_SIGNED = 'java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.';
const ANDROID_OTHER_NAME = 'Hostname node.example not verified:\n    certificate: sha256/abc=\n    DN: CN=other.example';
const IOS_REFUSED = 'The operation couldn’t be completed. (kCFStreamErrorDomainSSL error -9807.)';
const ANDROID_DOWN =
  'java.net.ConnectException: failed to connect to node.example (port 50002): connect failed: ECONNREFUSED (Connection refused)';
const ANSWER = 'answer';

// two servers' public keys, as a phone's socket reports them (base64)
const KEY_A = Buffer.from('04' + '11'.repeat(64), 'hex').toString('base64');
const KEY_B = Buffer.from('04' + '22'.repeat(64), 'hex').toString('base64');

/**
 * A server whose certificate does not pass the regular check: the handshake fails with `refusal` when the certificate is
 * checked, and without the check the server answers, showing `pubkey`.
 */
const selfSigned = (pubkey, refusal = ANDROID_SELF_SIGNED) => ({ pubkey, refusal });

// Per host, what the server is like; '*' for any other host:
//   ANSWER             a certificate from a public authority: it answers, checked or not
//   selfSigned(...)    see above
//   any other string   the failure every connection to it gets (a server that is down)
let verdicts = {};
// every TLS connection asked for: { host, port, rejectUnauthorized }
let dialed = [];
// every socket opened, in order, each with the requests written to it (`asked`)
let sockets = [];

class MockTlsSocket extends EventEmitter {
  constructor(pubkey) {
    super();
    this.pubkey = pubkey;
    this.asked = [];
    this.destroyed = false;
  }

  setTimeout() {}
  setEncoding() {}
  setKeepAlive() {}
  setNoDelay() {}
  end() {}
  destroy() {
    this.destroyed = true;
  }

  getPeerCertificate() {
    return Promise.resolve(this.pubkey ? { pubkey: this.pubkey } : null);
  }

  write(data) {
    for (const line of String(data).split('\n')) {
      if (!line) continue;
      const { id, method } = JSON.parse(line);
      this.asked.push(method);
      let result = null;
      if (method === 'server.version') result = ['Fulcrum 1.10.0', '1.4'];
      if (method === 'blockchain.headers.subscribe') result = { height: 850000, hex: '00' };
      Promise.resolve().then(() => this.emit('data', JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'));
    }
  }
}

const mockTls = {
  connect(config, onConnected) {
    dialed.push({ host: config.host, port: config.port, rejectUnauthorized: config.rejectUnauthorized });
    const verdict = verdicts[config.host] ?? verdicts['*'] ?? ANDROID_DOWN;
    const unchecked = config.rejectUnauthorized === false;
    const socket = new MockTlsSocket(typeof verdict === 'object' && unchecked ? verdict.pubkey : undefined);
    sockets.push(socket);
    Promise.resolve().then(() => {
      if (verdict === ANSWER || (typeof verdict === 'object' && unchecked)) {
        socket.emit('connect');
        onConnected();
      } else {
        socket.emit('error', typeof verdict === 'object' ? verdict.refusal : verdict);
      }
    });
    return socket;
  },
};

const flush = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const savedTls = global.tls;
let consoleLog;
let alertSpy;

beforeEach(async () => {
  global.tls = mockTls;
  verdicts = {};
  dialed = [];
  sockets = [];
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await AsyncStorage.clear();
});

afterEach(async () => {
  // the way out of the alert the user has: its Cancel resets the attempt count for the next test
  for (const [, , buttons] of alertSpy.mock.calls) buttons?.find(button => button.style === 'cancel')?.onPress();
  BlueElectrum.forceDisconnect();
  global.tls = savedTls;
  consoleLog.mockRestore();
  alertSpy.mockRestore();
});

async function saveServer(host, sslPort) {
  await AsyncStorage.setItem(BlueElectrum.ELECTRUM_HOST, host);
  await AsyncStorage.setItem(BlueElectrum.ELECTRUM_TCP_PORT, '');
  await AsyncStorage.setItem(BlueElectrum.ELECTRUM_SSL_PORT, sslPort);
}

// whether each connection asked for had the certificate checked, in order
const checked = () => dialed.map(d => d.rejectUnauthorized);

describe('built-in servers under their new names', () => {
  it.each([
    ['mainnet.foundationdevices.com', 'mainnet-0.foundation.xyz'],
    ['electrum1.bluewallet.io', 'electrum2.bluewallet.io'],
    ['Electrum3.BlueWallet.io', 'electrum2.bluewallet.io'],
  ])('a server saved as %s is dialed as %s, the name its certificate is issued for, and saved so', async (oldHost, newHost) => {
    await saveServer(oldHost, '50002');
    verdicts['*'] = ANSWER;

    await BlueElectrum.connectMain();
    await flush();

    expect(dialed[0]).toEqual({ host: newHost, port: '50002', rejectUnauthorized: true });
    expect(dialed.length).toBe(1);
    expect(await AsyncStorage.getItem(BlueElectrum.ELECTRUM_HOST)).toBe(newHost);
    expect(await AsyncStorage.getItem(BlueElectrum.ELECTRUM_SSL_PORT)).toBe('50002');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('canonicalHost moves only the renamed ones', () => {
    expect(BlueElectrum.canonicalHost('mainnet.foundationdevices.com')).toBe('mainnet-0.foundation.xyz');
    expect(BlueElectrum.canonicalHost(' ELECTRUM1.bluewallet.io ')).toBe('electrum2.bluewallet.io');
    expect(BlueElectrum.canonicalHost('node.example')).toBe('node.example');
    expect(BlueElectrum.canonicalHost('')).toBe('');
    expect(BlueElectrum.canonicalHost(null)).toBe(null);
  });

  it("BlueWallet's server is built in under the one name its certificate is issued for", () => {
    expect(BlueElectrum.hardcodedPeers).toContainEqual({ host: 'electrum2.bluewallet.io', ssl: '443' });
    expect(BlueElectrum.isPublicServer('electrum1.bluewallet.io')).toBe(true); // an old saved name is the same server
  });

  it('the Terms of Service name exactly the built-in servers, in English and Arabic', () => {
    const fs = require('fs');
    const path = require('path');
    const everNamed = [
      'electrum1.bluewallet.io',
      'electrum2.bluewallet.io',
      'electrum3.bluewallet.io',
      'mainnet.foundationdevices.com',
      'mainnet-0.foundation.xyz',
      'electrum.acinq.co',
      'electrum.blockstream.info',
      'electrum.bitaroo.net',
      'bitcoin.lukechilds.co',
      'bitcoin.lu.ke',
      'electrum.jochen-hoenicke.de',
    ];
    const builtIn = BlueElectrum.hardcodedPeers.map(peer => peer.host).sort();
    for (const file of ['src/screens/TermOfService/index.tsx', 'src/screens/TermOfService/TermsArabic.tsx']) {
      const terms = fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
      // a host counts when it is not part of a longer name, so mainnet-0.foundation.xyz is not also "foundation.xyz"
      const named = everNamed.filter(host => new RegExp(`(^|[^a-z0-9.-])${host.replace(/[.]/g, '\\.')}(?![a-z0-9-])`, 'i').test(terms));
      expect(named.sort()).toEqual(builtIn);
    }
  });

  it('every built-in server has a TLS port, and none of the dropped or renamed hosts is left', () => {
    const hosts = BlueElectrum.hardcodedPeers.map(peer => peer.host);
    expect(BlueElectrum.hardcodedPeers.every(peer => peer.ssl && !peer.tcp)).toBe(true);
    for (const gone of [
      'mainnet.foundationdevices.com',
      'electrum1.bluewallet.io',
      'electrum3.bluewallet.io',
      'bitcoin.lukechilds.co',
      'electrum.bitaroo.net',
      'electrum.jochen-hoenicke.de',
    ]) {
      expect(hosts).not.toContain(gone);
    }
  });
});

describe('a saved server with a self-signed certificate', () => {
  it.each([
    ['self-signed, on Android', ANDROID_SELF_SIGNED],
    ['issued for another name, on Android', ANDROID_OTHER_NAME],
    ['on iOS', IOS_REFUSED],
  ])('is connected to, and its key remembered, the first time it is met (%s)', async (_, refusal) => {
    await saveServer('node.example', '50002');
    verdicts['node.example'] = selfSigned(KEY_A, refusal);

    await BlueElectrum.connectMain();
    await flush();

    // the regular check first, which the certificate fails, then without it
    expect(checked()).toEqual([true, false]);
    expect(dialed.every(d => d.host === 'node.example' && d.port === '50002')).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
    expect(await BlueElectrum.isServerRememberedByKey('node.example', '50002')).toBe(true);
    expect((await BlueElectrum.getConfig()).connected).toBeTruthy();
    // nothing was asked over the connection that failed the check
    expect(sockets[0].asked).toEqual([]);
    expect(sockets[1].asked).toEqual(['server.version', 'blockchain.headers.subscribe']);
  });

  it('is connected to straight away from then on, while it shows the same key', async () => {
    await saveServer('node.example', '50002');
    await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
    verdicts['node.example'] = selfSigned(KEY_A);

    await BlueElectrum.connectMain();
    await flush();

    expect(checked()).toEqual([false]);
    expect(alertSpy).not.toHaveBeenCalled();
    expect((await BlueElectrum.getConfig()).connected).toBeTruthy();
  });

  describe('that shows another key than the one remembered', () => {
    beforeEach(async () => {
      await saveServer('node.example', '50002');
      await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
      verdicts['node.example'] = selfSigned(KEY_B);
    });

    it('is asked nothing about the wallet, is not tried again, and the user is asked what to do', async () => {
      await BlueElectrum.connectMain();
      await flush();

      expect(checked()).toEqual([false]);
      // the version handshake is all the stranger got, and its socket is closed
      expect(sockets[0].asked).toEqual(['server.version']);
      expect(sockets[0].destroyed).toBe(true);
      expect((await BlueElectrum.getConfig()).connected).toBeFalsy();
      expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));

      expect(alertSpy).toHaveBeenCalledTimes(1);
      const [title, message, buttons] = alertSpy.mock.calls[0];
      expect(title).toBe(loc.settings.electrum_cert_changed_title);
      expect(message).toBe(loc.formatString(loc.settings.electrum_cert_changed, { server: 'node.example:50002' }));
      expect(buttons.map(button => button.text)).toEqual([loc.settings.electrum_cert_trust, loc.settings.electrum_reset, loc._.cancel]);
    });

    it('is connected to once the user trusts the new certificate, and known by the new key from then on', async () => {
      await BlueElectrum.connectMain();
      await flush();
      const [, , buttons] = alertSpy.mock.calls[0];

      await buttons.find(button => button.text === loc.settings.electrum_cert_trust).onPress();
      await wait(1500);
      await flush();

      expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_B));
      expect(checked()).toEqual([false, false]);
      expect(sockets[1].asked).toEqual(['server.version', 'blockchain.headers.subscribe']);
      expect((await BlueElectrum.getConfig()).connected).toBeTruthy();
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });

    it('offers the built-in servers instead, through the same confirmation as the network alert', async () => {
      await BlueElectrum.connectMain();
      await flush();
      const [, , buttons] = alertSpy.mock.calls[0];

      buttons.find(button => button.text === loc.settings.electrum_reset).onPress();

      expect(alertSpy).toHaveBeenCalledTimes(2);
      expect(alertSpy.mock.calls[1][0]).toBe(loc.settings.electrum_reset);
      expect(alertSpy.mock.calls[1][1]).toBe(loc.settings.electrum_reset_to_default);
      // nothing is forgotten or changed until the user confirms
      expect(await AsyncStorage.getItem(BlueElectrum.ELECTRUM_HOST)).toBe('node.example');
      expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
    });

    it('does not put a second alert on top of the first, and still asks the server nothing', async () => {
      await BlueElectrum.connectMain();
      await flush();
      await BlueElectrum.connectMain();
      await flush();

      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(sockets.map(socket => socket.asked)).toEqual([['server.version'], ['server.version']]);
      expect((await BlueElectrum.getConfig()).connected).toBeFalsy();

      // once the user has put the question away, the next connection asks it again
      alertSpy.mock.calls[0][2].find(button => button.style === 'cancel').onPress();
      await BlueElectrum.connectMain();
      await flush();
      expect(alertSpy).toHaveBeenCalledTimes(2);
      expect(alertSpy.mock.calls[1][0]).toBe(loc.settings.electrum_cert_changed_title);
      expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
    });
  });

  it('whose connection drops is connected to anew, with its key compared again, rather than reconnected unseen', async () => {
    await saveServer('node.example', '50002');
    await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
    verdicts['node.example'] = selfSigned(KEY_A);
    await BlueElectrum.connectMain();
    await flush();
    expect((await BlueElectrum.getConfig()).connected).toBeTruthy();

    // the connection drops, and whoever answers next shows another key
    verdicts['node.example'] = selfSigned(KEY_B);
    sockets[0].emit('close');
    // electrum-client looks to reconnect after 1 s; the new connection is made 0.5 s after that
    await wait(3000);
    await flush();

    expect(checked()).toEqual([false, false]);
    expect(sockets[1].asked).toEqual(['server.version']);
    expect(sockets[1].destroyed).toBe(true);
    expect((await BlueElectrum.getConfig()).connected).toBeFalsy();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(loc.settings.electrum_cert_changed_title);
  }, 10000);

  it('is connected to anew after a drop even when a ping has failed in the meantime', async () => {
    await saveServer('node.example', '50002');
    await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
    verdicts['node.example'] = selfSigned(KEY_A);
    await BlueElectrum.connectMain();
    await flush();

    // the connection drops, and the online check pings before electrum-client gets to reconnecting: the ping fails,
    // which marks the connection as down
    sockets[0].emit('close');
    expect(await BlueElectrum.ping()).toBe(false);
    await wait(3000);
    await flush();

    expect(checked()).toEqual([false, false]);
    expect(sockets[1].asked).toEqual(['server.version', 'blockchain.headers.subscribe']);
    expect((await BlueElectrum.getConfig()).connected).toBeTruthy();
    expect(await BlueElectrum.ping()).toBe(true);
    expect(alertSpy).not.toHaveBeenCalled();
  }, 10000);

  it('whose key cannot be read is not connected to, and the user is told', async () => {
    await saveServer('node.example', '50002');
    verdicts['node.example'] = selfSigned(undefined);

    await BlueElectrum.connectMain();
    await flush();

    expect(checked()).toEqual([true, false]);
    expect(sockets[1].asked).toEqual(['server.version']);
    expect((await BlueElectrum.getConfig()).connected).toBeFalsy();
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(loc.settings.electrum_cert_refused_title);
  });
});

describe('a saved server with a certificate from a public authority', () => {
  it('is remembered as such when it connects', async () => {
    await saveServer('node.example', '50002');
    verdicts['node.example'] = ANSWER;

    await BlueElectrum.connectMain();
    await flush();

    expect(checked()).toEqual([true]);
    expect(await getServerIdentity('node.example', '50002')).toBe(CA);
    expect(await BlueElectrum.isServerRememberedByKey('node.example', '50002')).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['self-signed, on Android', ANDROID_SELF_SIGNED],
    ['issued for another name, on Android', ANDROID_OTHER_NAME],
    ['on iOS', IOS_REFUSED],
  ])(
    'is held to it: a certificate refused later is tried once, never unchecked, and the user is told what to do (%s)',
    async (_, refusal) => {
      await saveServer('node.example', '50002');
      await saveServerIdentity('node.example', '50002', CA);
      verdicts['node.example'] = selfSigned(KEY_A, refusal);

      await BlueElectrum.connectMain();
      await flush();

      expect(dialed).toEqual([{ host: 'node.example', port: '50002', rejectUnauthorized: true }]);
      expect(sockets[0].asked).toEqual([]);
      expect(await getServerIdentity('node.example', '50002')).toBe(CA);
      expect(alertSpy).toHaveBeenCalledTimes(1);
      const [title, message, buttons] = alertSpy.mock.calls[0];
      expect(title).toBe(loc.settings.electrum_cert_refused_title);
      expect(message).toBe(loc.formatString(loc.settings.electrum_cert_refused_saved, { server: 'node.example:50002' }));
      expect(message).toContain('Server history');
      expect(buttons.map(button => button.text)).toEqual([loc.wallets.list_tryagain, loc.settings.electrum_reset, loc._.cancel]);
    },
  );
});

describe('a saved server that is merely down', () => {
  it('is retried as before, and gets the network error', async () => {
    await saveServer('node.example', '50002');
    await saveServerIdentity('node.example', '50002', CA);
    verdicts['node.example'] = ANDROID_DOWN;

    await BlueElectrum.connectMain();
    await flush();

    expect(dialed.length).toBe(5);
    expect(dialed.every(d => d.host === 'node.example' && d.rejectUnauthorized === true)).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message] = alertSpy.mock.calls[0];
    expect(title).toBe(loc.errors.network);
    expect(message).toBe(loc.formatString(loc.settings.electrum_unable_to_connect, { server: 'node.example:50002' }));
  }, 15000);

  it('also when it was never met: both checks are tried each time, and nothing is remembered', async () => {
    await saveServer('node.example', '50002');
    verdicts['node.example'] = ANDROID_DOWN;

    await BlueElectrum.connectMain();
    await flush();

    expect(checked()).toEqual([true, false, true, false, true, false, true, false, true, false]);
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe(loc.errors.network);
  }, 15000);
});

describe('built-in servers whose certificates are refused', () => {
  it('each is tried in turn, never unchecked, then the user is warned about the network', async () => {
    verdicts['*'] = selfSigned(KEY_A, IOS_REFUSED);

    await BlueElectrum.connectMain();
    await flush();

    expect(dialed.length).toBe(5);
    expect(dialed.every(d => d.rejectUnauthorized === true)).toBe(true);
    // the rotation reaches every built-in server (it used to skip the last one)
    expect(new Set(dialed.map(d => d.host))).toEqual(new Set(BlueElectrum.hardcodedPeers.map(peer => peer.host)));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message] = alertSpy.mock.calls[0];
    const last = dialed[dialed.length - 1];
    expect(title).toBe(loc.settings.electrum_cert_refused_title);
    expect(message).toBe(loc.formatString(loc.settings.electrum_cert_refused_default, { server: `${last.host}:${last.port}` }));
    expect(message).toContain('another network');
    // and nothing is remembered about them
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  }, 15000);

  it('one impostor among them is skipped and the next server is used', async () => {
    verdicts['*'] = ANSWER;
    const first = BlueElectrum.hardcodedPeers.map(peer => peer.host);
    // whichever is dialed first refuses; found out by dialing
    verdicts.__first = true;
    const original = mockTls.connect;
    mockTls.connect = (config, onConnected) => {
      if (verdicts.__first) {
        verdicts.__first = false;
        verdicts[config.host] = selfSigned(KEY_A);
      }
      return original.call(mockTls, config, onConnected);
    };
    try {
      await BlueElectrum.connectMain();
      await flush();
    } finally {
      mockTls.connect = original;
    }

    expect(dialed.length).toBe(2);
    expect(dialed.every(d => d.rejectUnauthorized === true)).toBe(true);
    expect(dialed[0].host).not.toBe(dialed[1].host);
    expect(first).toContain(dialed[1].host);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });
});

describe('testing a server from settings', () => {
  // what the screen passes once the user has said to trust the key a server shows
  const saving = { userChoice: true };

  it('a self-signed server answers, and its key is remembered', async () => {
    verdicts['node.example'] = selfSigned(KEY_A);

    expect(await BlueElectrum.testConnection('node.example', '', '50002')).toBe(true);

    expect(checked()).toEqual([true, false]);
    expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
    expect(await BlueElectrum.isServerRememberedByKey('node.example', '50002')).toBe(true);
  });

  it('a server with a certificate from a public authority answers, and is remembered as such', async () => {
    verdicts['node.example'] = ANSWER;

    expect(await BlueElectrum.testConnection('node.example', '', '50002', saving)).toBe(true);

    expect(checked()).toEqual([true]);
    expect(await getServerIdentity('node.example', '50002')).toBe(CA);
    expect(await BlueElectrum.isServerRememberedByKey('node.example', '50002')).toBe(false);
  });

  it('a server that shows a new key is taken with it once the user has said to trust it', async () => {
    await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
    verdicts['node.example'] = selfSigned(KEY_B);

    expect(await BlueElectrum.testConnection('node.example', '', '50002', saving)).toBe(true);

    expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_B));
  });

  it('until then, saved again or probed by the app itself, it is refused, and the key remembered stays', async () => {
    await saveServerIdentity('node.example', '50002', pubkeyFingerprint(KEY_A));
    verdicts['node.example'] = selfSigned(KEY_B);

    const refused = await BlueElectrum.testConnection('node.example', '', '50002').catch(e => e);

    expect(refused).toBeInstanceOf(BlueElectrum.ServerIdentityError);
    expect(refused.change.newPubkey).toBe(pubkeyFingerprint(KEY_B));
    expect(checked()).toEqual([false]);
    expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
  });

  it('a server that showed a certificate from a public authority before is not saved with a self-signed one', async () => {
    await saveServerIdentity('node.example', '50002', CA);
    verdicts['node.example'] = selfSigned(KEY_A);

    await expect(BlueElectrum.testConnection('node.example', '', '50002', saving)).rejects.toBeInstanceOf(
      BlueElectrum.ElectrumCertificateError,
    );
    await expect(BlueElectrum.testConnection('node.example', '', '50002', saving)).rejects.toMatchObject({
      host: 'node.example',
      port: '50002',
    });

    expect(dialed.every(d => d.rejectUnauthorized === true)).toBe(true);
    expect(await getServerIdentity('node.example', '50002')).toBe(CA);
  });

  it('unless the user clears what is remembered first', async () => {
    await saveServerIdentity('node.example', '50002', CA);
    verdicts['node.example'] = selfSigned(KEY_A);

    await BlueElectrum.forgetServerIdentities();

    expect(await BlueElectrum.testConnection('node.example', '', '50002', saving)).toBe(true);
    expect(await getServerIdentity('node.example', '50002')).toBe(pubkeyFingerprint(KEY_A));
  });

  it.each(BlueElectrum.hardcodedPeers.map(peer => [peer.host, peer.ssl]))(
    'a built-in server (%s) is never saved with a certificate that fails the check',
    async (host, ssl) => {
      verdicts[host] = selfSigned(KEY_A);
      verdicts[host.toUpperCase()] = selfSigned(KEY_A);

      await expect(BlueElectrum.testConnection(host, '', ssl, saving)).rejects.toBeInstanceOf(BlueElectrum.ElectrumCertificateError);
      // under any spelling of the name, and on any port
      await expect(BlueElectrum.testConnection(host.toUpperCase(), '', '700', saving)).rejects.toBeInstanceOf(
        BlueElectrum.ElectrumCertificateError,
      );

      expect(dialed.every(d => d.rejectUnauthorized === true)).toBe(true);
      expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
    },
  );

  it('a server whose key cannot be read is reported as a refused certificate, not as a server that is down', async () => {
    verdicts['node.example'] = selfSigned(undefined);

    await expect(BlueElectrum.testConnection('node.example', '', '50002', saving)).rejects.toBeInstanceOf(
      BlueElectrum.ElectrumCertificateError,
    );

    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });

  it('a server that is down is false, one that answers is true', async () => {
    verdicts['down.example'] = ANDROID_DOWN;
    verdicts['up.example'] = ANSWER;
    expect(await BlueElectrum.testConnection('down.example', '', '50002', saving)).toBe(false);
    expect(await BlueElectrum.testConnection('up.example', '', '50002', saving)).toBe(true);
  });

  it('over TCP nothing is checked or remembered, as before', async () => {
    const savedNet = global.net;
    global.net = {
      Socket: class extends MockTlsSocket {
        connect(port, host, onConnected) {
          Promise.resolve().then(() => {
            this.emit('connect');
            onConnected();
          });
        }
      },
    };
    try {
      expect(await BlueElectrum.testConnection('node.example', '50001', '', saving)).toBe(true);
    } finally {
      global.net = savedNet;
    }
    expect(dialed).toEqual([]);
    expect(await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)).toBeNull();
  });
});
