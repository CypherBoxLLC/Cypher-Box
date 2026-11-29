import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { LegacyWallet, SegwitBech32Wallet, SegwitP2SHWallet, TaprootWallet } from '../class';
import DefaultPreference from 'react-native-default-preference';
import loc from '../loc';
import { isConnectionLostError } from '../src/helpers/broadcastOutcome';
import WidgetCommunication from './WidgetCommunication';
import alert from '../components/Alert';
const bitcoin = require('bitcoinjs-lib');
// electrum-client, with every request settling and the server's certificate checked: see GuardedElectrumClient.js
const ElectrumClient = require('./GuardedElectrumClient');
const { isCertificateError, ElectrumCertificateError } = require('./electrumCertificate');
const {
  ServerIdentityError,
  validationModes,
  verifyServerIdentity,
  saveServerIdentity,
  forgetServerIdentities,
  isRememberedByKey,
} = require('./electrumServerIdentity');
const reverse = require('buffer-reverse');
const BigNumber = require('bignumber.js');

const Realm = require('realm');

const ELECTRUM_HOST = 'electrum_host';
const ELECTRUM_TCP_PORT = 'electrum_tcp_port';
const ELECTRUM_SSL_PORT = 'electrum_ssl_port';
const ELECTRUM_SERVER_HISTORY = 'electrum_server_history';
const ELECTRUM_CONNECTION_DISABLED = 'electrum_disabled';

let _realm;
async function _getRealm() {
  if (_realm) return _realm;

  const password = bitcoin.crypto.sha256(Buffer.from('fyegjitkyf[eqjnc.lf')).toString('hex');
  const buf = Buffer.from(password + password, 'hex');
  const encryptionKey = Int8Array.from(buf);
  const path = 'electrumcache.realm';

  const schema = [
    {
      name: 'Cache',
      primaryKey: 'cache_key',
      properties: {
        cache_key: { type: 'string', indexed: true },
        cache_value: 'string', // stringified json
      },
    },
  ];
  _realm = await Realm.open({
    schema,
    path,
    encryptionKey,
  });
  return _realm;
}

const storageKey = 'ELECTRUM_PEERS';
// The built-in servers. Each connection checks the server's certificate (GuardedElectrumClient), so every one here has a
// certificate from a public authority issued for the exact name dialed. Checked on 2026-11-26 from a Mac with
//   openssl s_client -connect HOST:PORT -servername HOST -verify_hostname HOST </dev/null
// Dropped at that check: bitcoin.lukechilds.co and electrum.bitaroo.net (self-signed) and electrum.jochen-hoenicke.de
// (refused connections). mainnet.foundationdevices.com answers with a certificate for mainnet-0.foundation.xyz only, so
// that is the name dialed now. Old names a user may have saved are moved over: renamedHosts.
//
// BlueWallet's server refused connections on 2026-11-26 and was left out. Checked again on 2026-11-29:
// electrum2.bluewallet.io:443 has a certificate issued for that name and answered server.version and
// blockchain.headers.subscribe on five tries in a row, so it is built in again. electrum1 and electrum3 serve the same
// certificate, which does not name them, and nothing listens on 50002 there. BlueWallet's replacement for lukechilds,
// bitcoin.lu.ke, is self-signed too.
//
// The Terms of Service name these servers (src/screens/TermOfService, English and Arabic): keep them in step.
const defaultPeer = { host: 'electrum.acinq.co', ssl: '50002' };
const hardcodedPeers = [
  { host: 'mainnet-0.foundation.xyz', ssl: '50002' },
  { host: 'electrum.acinq.co', ssl: '50002' },
  { host: 'electrum.blockstream.info', ssl: '50002' },
  { host: 'electrum2.bluewallet.io', ssl: '443' },
];

// Hosts that used to be built in. Same servers, but their certificates are issued for the new names only (BlueWallet's
// is issued for electrum2.bluewallet.io alone).
const renamedHosts = {
  'mainnet.foundationdevices.com': 'mainnet-0.foundation.xyz',
  'electrum1.bluewallet.io': 'electrum2.bluewallet.io',
  'electrum3.bluewallet.io': 'electrum2.bluewallet.io',
};

/** The name to dial for a host: the new name of a renamed built-in server, any other host as given. */
function canonicalHost(host) {
  if (!host) return host;
  return renamedHosts[host.trim().toLowerCase()] || host;
}

/** Whether the host is one of the built-in servers: those must show a certificate from a public authority, always. */
function isBuiltInHost(host) {
  if (!host) return false;
  const name = String(canonicalHost(host)).trim().toLowerCase();
  return hardcodedPeers.some(peer => peer.host === name);
}

/**
 * The client whose server is known to be the one meant (electrumServerIdentity.js): the only one anything is asked of.
 * @type {ElectrumClient}
 */
let mainClient;
// The client of the latest connection attempt, until its server is known to be the one meant. Kept apart from mainClient
// so that nothing about the wallet is asked of a server before that. Stays after a failed attempt: settings shows it as
// the server being tried.
let pendingClient;
// Counts connection attempts and disconnects: an attempt that comes back to another number has been overtaken, and drops
// its connection instead of putting it in place.
let connectionEpoch = 0;
let mainConnected = false;
let wasConnectedAtLeastOnce = false;
let serverName = false;
let disableBatching = false;
let connectionAttempt = 0;
let currentPeerIndex = Math.floor(Math.random() * hardcodedPeers.length);
// the server connectMain last tried, which serverAnswers() tries again once the open connection is down
let lastPeer = null;

let latestBlockheight = false;
let latestBlockheightTimestamp = false;

const txhashHeightCache = {};

async function isDisabled() {
  let result;
  try {
    const savedValue = await AsyncStorage.getItem(ELECTRUM_CONNECTION_DISABLED);
    if (savedValue === null) {
      result = false;
    } else {
      result = savedValue;
    }
  } catch {
    result = false;
  }
  return !!result;
}

async function setDisabled(disabled = true) {
  return AsyncStorage.setItem(ELECTRUM_CONNECTION_DISABLED, disabled ? '1' : '');
}

function closeClient(client) {
  try {
    if (client && client.close) client.close();
  } catch (_) {
    // closed already, or never opened
  }
}

/** Closes the connection in use and the one being made. Both stay where they are: settings still names the server. */
function closeClients() {
  closeClient(mainClient);
  closeClient(pendingClient);
}

async function connectMain() {
  if (await isDisabled()) {
    console.log('Electrum connection disabled by user. Skipping connectMain call');
    return;
  }
  let usingPeer = await getNextPeer();
  const savedPeer = await getSavedPeer();
  const usingSaved = !!(savedPeer && savedPeer.host && (savedPeer.tcp || savedPeer.ssl));
  if (usingSaved) {
    usingPeer = savedPeer;
  }
  lastPeer = usingPeer;

  await DefaultPreference.setName('group.io.cypherbox.btc');
  try {
    if (usingPeer.host.endsWith('onion')) {
      const randomPeer = await getCurrentPeer();
      await DefaultPreference.set(ELECTRUM_HOST, randomPeer.host);
      await DefaultPreference.set(ELECTRUM_TCP_PORT, randomPeer.tcp);
      await DefaultPreference.set(ELECTRUM_SSL_PORT, randomPeer.ssl);
    } else {
      await DefaultPreference.set(ELECTRUM_HOST, usingPeer.host);
      await DefaultPreference.set(ELECTRUM_TCP_PORT, usingPeer.tcp);
      await DefaultPreference.set(ELECTRUM_SSL_PORT, usingPeer.ssl);
    }

    WidgetCommunication.reloadAllTimelines();
  } catch (e) {
    // Must be running on Android
    console.log(e);
  }

  // the server answered but its certificate was refused (GuardedElectrumClient), so nothing was sent to it
  let certificateRefused = false;
  // the server shows another key than the one remembered for it: for the user to decide, see presentServerKeyChangeAlert
  let keyChange = null;
  const builtIn = isBuiltInHost(usingPeer.host);
  // The certificate checks to try, in order. A server never met before gets the regular check and, failing that, none
  // at the socket: its public key is then what it is known by from here on (electrumServerIdentity.js).
  const modes = usingPeer.ssl ? await validationModes(usingPeer.host, usingPeer.ssl, { builtIn }) : [false];
  for (const validated of modes) {
    certificateRefused = false;
    const epoch = ++connectionEpoch;
    let client;
    // the server is the one meant, so whatever fails after that is not for the other check to try
    let verified = false;
    try {
      console.log('begin connection:', JSON.stringify(usingPeer), usingPeer.ssl && !validated ? '(known by its key)' : '');
      client = new ElectrumClient(global.net, global.tls, usingPeer.ssl || usingPeer.tcp, usingPeer.host, usingPeer.ssl ? 'tls' : 'tcp', {
        rejectUnauthorized: validated,
      });
      pendingClient = client;
      const thisClient = client;

      client.onError = function (e) {
        console.log('electrum mainClient.onError():', e.message);
        if (mainConnected && mainClient === thisClient) {
          // most likely got a timeout from electrum ping. lets reconnect
          // but only if we were previously connected (mainConnected), otherwise theres other
          // code which does connection retries
          mainClient.close();
          mainConnected = false;
          // dropping `mainConnected` flag ensures there wont be reconnection race condition if several
          // errors triggered
          console.log('reconnecting after socket error');
          setTimeout(connectMain, usingPeer.host.endsWith('.onion') ? 4000 : 500);
        }
      };
      // A client opened without the certificate check doesn't reconnect by itself when its socket closes
      // (GuardedElectrumClient.reconnect): the new socket would be taken for the server unseen. The connection is made
      // anew here instead, which compares the key again. Whatever mainConnected says by now: a ping that failed in the
      // meantime (ping(), which the online check calls) has already switched it off, and electrum-client's own
      // reconnect, which this stands in for, doesn't look at it either. It is enough that this is still the client in
      // use; had another connection taken its place, there would be nothing to do.
      client.onReconnectRefused = function () {
        if (mainClient === thisClient) {
          mainConnected = false;
          console.log('reconnecting after the connection closed');
          setTimeout(connectMain, usingPeer.host.endsWith('.onion') ? 4000 : 500);
        }
      };
      const ver = await client.initElectrum({ client: 'bluewallet', version: '1.4' });
      // before anything about the wallet is asked: only the client's name and protocol version went out so far
      if (usingPeer.ssl) await verifyServerIdentity(client, usingPeer.host, usingPeer.ssl, validated, { builtIn });
      verified = true;
      if (epoch !== connectionEpoch) {
        // a disconnect or another attempt came in meanwhile: this connection is not the one wanted any more
        console.log('connection attempt overtaken:', JSON.stringify(usingPeer));
        closeClient(client);
        return;
      }
      pendingClient = undefined;
      mainClient = client;
      if (ver && ver[0]) {
        console.log('connected to ', ver);
        serverName = ver[0];
        mainConnected = true;
        wasConnectedAtLeastOnce = true;
        if (ver[0].startsWith('ElectrumPersonalServer') || ver[0].startsWith('electrs') || ver[0].startsWith('Fulcrum')) {
          disableBatching = true;

          // exeptions for versions:
          const [electrumImplementation, electrumVersion] = ver[0].split(' ');
          switch (electrumImplementation) {
            case 'electrs':
              if (semVerToInt(electrumVersion) >= semVerToInt('0.9.0')) {
                disableBatching = false;
              }
              break;
            case 'electrs-esplora':
              // its a different one, and it does NOT support batching
              // nop
              break;
            case 'Fulcrum':
              if (semVerToInt(electrumVersion) >= semVerToInt('1.9.0')) {
                disableBatching = false;
              }
              break;
          }
        }
        const header = await client.blockchainHeaders_subscribe();
        if (header && header.height) {
          latestBlockheight = header.height;
          latestBlockheightTimestamp = Math.floor(+new Date() / 1000);
        }
        // AsyncStorage.setItem(storageKey, JSON.stringify(peers));  TODO: refactor
      }
    } catch (e) {
      console.log('bad connection:', JSON.stringify(usingPeer), e);
      if (client) closeClient(client);
      if (epoch !== connectionEpoch) return; // overtaken, as above: whoever came in decides what happens next
      if (mainClient === client) mainConnected = false;
      if (e instanceof ServerIdentityError) {
        // nothing the other check or another try could change: the server shows this key until the user decides
        keyChange = e.change || null;
        certificateRefused = !e.change;
        break;
      }
      certificateRefused = !!usingPeer.ssl && validated && isCertificateError(e);
    }
    if (mainConnected || verified) break;
  }

  if (!mainConnected) {
    console.log('retry');
    connectionAttempt = connectionAttempt + 1;
    closeClients();
    if (keyChange) {
      presentServerKeyChangeAlert(usingPeer, keyChange);
    } else if (certificateRefused && usingSaved) {
      // the saved server shows the same certificate on every try, so retrying can't help: only the user can act (renew
      // the certificate, say that it was replaced on purpose, or go back to the built-in servers)
      presentNetworkErrorAlert(usingPeer, true);
    } else if (connectionAttempt >= 5) {
      presentNetworkErrorAlert(usingPeer, certificateRefused);
    } else {
      console.log('reconnection attempt #', connectionAttempt);
      await new Promise(resolve => setTimeout(resolve, 500)); // sleep
      return connectMain();
    }
  }
}

// "Use this phone only for signing" is on. Required when asked: the store is app code this module doesn't load.
function isSigningPhone() {
  try {
    return !!require('../src/stores/authStore').default.getState().signingMode;
  } catch (_) {
    return false;
  }
}

// No wallet in the app's storage. Required when asked: BlueApp loads this module, so it can't be loaded from the top.
function hasNoWallets() {
  try {
    return require('../BlueApp').getWallets().length === 0;
  } catch (_) {
    return false;
  }
}

/**
 * @param usingPeer the server the last attempt dialed, if any
 * @param certificateRefused whether that attempt failed on the server's certificate rather than on reaching it: a
 *   built-in server's is then someone on the network posing as it (or a certificate gone bad, which the user can't fix);
 *   a saved server's is the user's own server to put right, or to leave
 */
async function presentNetworkErrorAlert(usingPeer, certificateRefused = false) {
  if (await isDisabled()) {
    console.log(
      'Electrum connection disabled by user. Perhaps we are attempting to show this network error alert after the user disabled connections.',
    );
    return;
  }
  if (isSigningPhone()) {
    // a phone kept offline to sign with isn't meant to reach the server, so there's nothing to fix; as Cancel would
    console.log('Signing mode: not showing the network error alert');
    connectionAttempt = 0;
    return;
  }
  if (hasNoWallets()) {
    // nothing here needs the server yet: a fresh install still on the Terms, the seed-signer gate (which asks for the
    // phone to be offline), or wallets not loaded yet; no alert over those screens, a look again in a while, and the
    // alert once there is a wallet to serve
    console.log('No wallets: not showing the network error alert');
    connectionAttempt = 0;
    setTimeout(connectMain, 15000);
    return;
  }
  const server = usingPeer ? { server: `${usingPeer.host}:${usingPeer.ssl || usingPeer.tcp}` } : {};
  let title = loc.errors.network;
  let message = loc.formatString(usingPeer ? loc.settings.electrum_unable_to_connect : loc.settings.electrum_error_connect, server);
  if (certificateRefused && usingPeer) {
    const builtIn = hardcodedPeers.some(peer => peer.host === usingPeer.host && peer.ssl === usingPeer.ssl);
    title = loc.settings.electrum_cert_refused_title;
    message = loc.formatString(builtIn ? loc.settings.electrum_cert_refused_default : loc.settings.electrum_cert_refused_saved, server);
  }
  Alert.alert(
    title,
    message,
    [
      {
        text: loc.wallets.list_tryagain,
        onPress: () => {
          connectionAttempt = 0;
          closeClients();
          setTimeout(connectMain, 500);
        },
        style: 'default',
      },
      {
        text: loc.settings.electrum_reset,
        onPress: () => {
          confirmResetToDefault();
          connectionAttempt = 0;
          closeClients();
        },
        style: 'destructive',
      },
      {
        text: loc._.cancel,
        onPress: () => {
          connectionAttempt = 0;
          closeClients();
        },
        style: 'cancel',
      },
    ],
    { cancelable: false },
  );
}

/** Asks whether to go back to the built-in servers, and does when the user says so. */
function confirmResetToDefault() {
  Alert.alert(
    loc.settings.electrum_reset,
    loc.settings.electrum_reset_to_default,
    [
      {
        text: loc._.cancel,
        style: 'cancel',
        onPress: () => { },
      },
      {
        text: loc._.ok,
        style: 'destructive',
        onPress: async () => {
          await AsyncStorage.setItem(ELECTRUM_HOST, '');
          await AsyncStorage.setItem(ELECTRUM_TCP_PORT, '');
          await AsyncStorage.setItem(ELECTRUM_SSL_PORT, '');
          try {
            await DefaultPreference.setName('group.io.cypherbox.btc');
            await DefaultPreference.clear(ELECTRUM_HOST);
            await DefaultPreference.clear(ELECTRUM_SSL_PORT);
            await DefaultPreference.clear(ELECTRUM_TCP_PORT);
            WidgetCommunication.reloadAllTimelines();
          } catch (e) {
            // Must be running on Android
            console.log(e);
          }
          alert(loc.settings.electrum_saved);
          setTimeout(connectMain, 500);
        },
      },
    ],
    { cancelable: true },
  );
}

// the key change the user is being asked about right now: another attempt that meets the same one meanwhile doesn't put
// a second alert on top of the first
let serverKeyChangeShown = null;

/**
 * A server known by its key shows another one. Either its owner replaced the certificate, or someone on the network is
 * posing as it, and the app can't tell which: the user is asked. Nothing is asked of the server until then, and no
 * other try is made, since it would meet the same key.
 *
 * @param usingPeer the saved server
 * @param change {{host: string, port: string, savedPubkey: string, newPubkey: string}} from ServerIdentityError
 */
async function presentServerKeyChangeAlert(usingPeer, change) {
  if (await isDisabled()) return;
  if (isSigningPhone()) {
    // as presentNetworkErrorAlert: a phone kept offline to sign with isn't meant to reach the server
    connectionAttempt = 0;
    return;
  }
  if (hasNoWallets()) {
    // as presentNetworkErrorAlert: no alert over the first screens, a look again in a while
    connectionAttempt = 0;
    setTimeout(connectMain, 15000);
    return;
  }
  const shown = JSON.stringify(change);
  if (shown === serverKeyChangeShown) return;
  serverKeyChangeShown = shown;
  Alert.alert(
    loc.settings.electrum_cert_changed_title,
    loc.formatString(loc.settings.electrum_cert_changed, { server: `${usingPeer.host}:${usingPeer.ssl}` }),
    [
      {
        text: loc.settings.electrum_cert_trust,
        onPress: async () => {
          serverKeyChangeShown = null;
          connectionAttempt = 0;
          await saveServerIdentity(change.host, change.port, change.newPubkey);
          setTimeout(connectMain, 500);
        },
        style: 'default',
      },
      {
        text: loc.settings.electrum_reset,
        onPress: () => {
          serverKeyChangeShown = null;
          connectionAttempt = 0;
          confirmResetToDefault();
        },
        style: 'destructive',
      },
      {
        text: loc._.cancel,
        onPress: () => {
          // the server stays as it is, not connected to: the next connection (the app's next start, or the server saved
          // again in settings) meets the question again, or settles it
          serverKeyChangeShown = null;
          connectionAttempt = 0;
        },
        style: 'cancel',
      },
    ],
    { cancelable: false },
  );
}

async function getCurrentPeer() {
  return hardcodedPeers[currentPeerIndex];
}

/**
 * Returns NEXT hardcoded electrum server (increments index after use)
 *
 * @returns {Promise<{tcp, host, ssl?}|*>}
 */
async function getNextPeer() {
  const peer = getCurrentPeer();
  currentPeerIndex++;
  // past the last one, start over (it used to skip the last server: with fewer servers now, each one counts)
  if (currentPeerIndex >= hardcodedPeers.length) currentPeerIndex = 0;
  return peer;
}

async function getSavedPeer() {
  let host = await AsyncStorage.getItem(ELECTRUM_HOST);
  const port = await AsyncStorage.getItem(ELECTRUM_TCP_PORT);
  const sslPort = await AsyncStorage.getItem(ELECTRUM_SSL_PORT);
  // a built-in server saved under its old name is moved to the name its certificate is issued for, for good
  const renamed = canonicalHost(host);
  if (host && renamed !== host) {
    host = renamed;
    await AsyncStorage.setItem(ELECTRUM_HOST, host);
  }
  return { host, tcp: port, ssl: sslPort };
}

/**
 * Returns random electrum server out of list of servers
 * previous electrum server told us. Nearly half of them is
 * usually offline.
 * Not used for now.
 *
 * @returns {Promise<{tcp: number, host: string}>}
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function getRandomDynamicPeer() {
  try {
    let peers = JSON.parse(await AsyncStorage.getItem(storageKey));
    peers = peers.sort(() => Math.random() - 0.5); // shuffle
    for (const peer of peers) {
      const ret = {};
      ret.host = peer[1];
      for (const item of peer[2]) {
        if (item.startsWith('t')) {
          ret.tcp = item.replace('t', '');
        }
      }
      if (ret.host && ret.tcp) return ret;
    }

    return defaultPeer; // failed to find random client, using default
  } catch (_) {
    return defaultPeer; // smth went wrong, using default
  }
}

/**
 *
 * @param address {String}
 * @returns {Promise<Object>}
 */
module.exports.getBalanceByAddress = async function (address) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  const script = bitcoin.address.toOutputScript(address);
  const hash = bitcoin.crypto.sha256(script);
  const reversedHash = Buffer.from(reverse(hash));
  const balance = await mainClient.blockchainScripthash_getBalance(reversedHash.toString('hex'));
  balance.addr = address;
  return balance;
};

module.exports.getConfig = async function () {
  // the latest attempt while one is under way or has failed, as before it was kept apart from the client in use
  const client = pendingClient || mainClient;
  if (!client) throw new Error('Electrum client is not connected');
  return {
    host: client.host,
    port: client.port,
    serverName,
    // a server not yet known to be the one meant is not connected to, whatever its socket says
    connected: client === mainClient && client.timeLastCall !== 0 && client.status,
  };
};

module.exports.getSecondsSinceLastRequest = function () {
  return mainClient && mainClient.timeLastCall ? (+new Date() - mainClient.timeLastCall) / 1000 : -1;
};

/**
 *
 * @param address {String}
 * @returns {Promise<Array>}
 */
module.exports.getTransactionsByAddress = async function (address) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  const script = bitcoin.address.toOutputScript(address);
  const hash = bitcoin.crypto.sha256(script);
  const reversedHash = Buffer.from(reverse(hash));
  const history = await mainClient.blockchainScripthash_getHistory(reversedHash.toString('hex'));
  for (const h of history || []) {
    if (h.tx_hash) txhashHeightCache[h.tx_hash] = h.height; // cache tx height
  }

  return history;
};

/**
 *
 * @param address {String}
 * @returns {Promise<Array>}
 */
module.exports.getMempoolTransactionsByAddress = async function (address) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  const script = bitcoin.address.toOutputScript(address);
  const hash = bitcoin.crypto.sha256(script);
  const reversedHash = Buffer.from(reverse(hash));
  return mainClient.blockchainScripthash_getMempool(reversedHash.toString('hex'));
};

module.exports.ping = async function () {
  try {
    await mainClient.server_ping();
  } catch (_) {
    mainConnected = false;
    return false;
  }
  return true;
};

module.exports.getTransactionsFullByAddress = async function (address) {
  const txs = await this.getTransactionsByAddress(address);
  const ret = [];
  for (const tx of txs) {
    let full;
    try {
      full = await mainClient.blockchainTransaction_get(tx.tx_hash, true);
    } catch (error) {
      if (String(error?.message ?? error).startsWith('verbose transactions are currently unsupported')) {
        // apparently, stupid esplora instead of returning txhex when it cant return verbose tx started
        // throwing a proper exception. lets fetch txhex manually and decode on our end
        const txhex = await mainClient.blockchainTransaction_get(tx.tx_hash, false);
        full = txhexToElectrumTransaction(txhex);
      } else {
        // nope, its something else
        throw new Error(String(error?.message ?? error));
      }
    }
    full.address = address;
    for (const input of full.vin) {
      // now we need to fetch previous TX where this VIN became an output, so we can see its amount
      let prevTxForVin;
      try {
        prevTxForVin = await mainClient.blockchainTransaction_get(input.txid, true);
      } catch (error) {
        if (String(error?.message ?? error).startsWith('verbose transactions are currently unsupported')) {
          // apparently, stupid esplora instead of returning txhex when it cant return verbose tx started
          // throwing a proper exception. lets fetch txhex manually and decode on our end
          const txhex = await mainClient.blockchainTransaction_get(input.txid, false);
          prevTxForVin = txhexToElectrumTransaction(txhex);
        } else {
          // nope, its something else
          throw new Error(String(error?.message ?? error));
        }
      }
      if (prevTxForVin && prevTxForVin.vout && prevTxForVin.vout[input.vout]) {
        input.value = prevTxForVin.vout[input.vout].value;
        // also, we extract destination address from prev output:
        if (prevTxForVin.vout[input.vout].scriptPubKey && prevTxForVin.vout[input.vout].scriptPubKey.addresses) {
          input.addresses = prevTxForVin.vout[input.vout].scriptPubKey.addresses;
        }
        // in bitcoin core 22.0.0+ they removed `.addresses` and replaced it with plain `.address`:
        if (prevTxForVin.vout[input.vout]?.scriptPubKey?.address) {
          input.addresses = [prevTxForVin.vout[input.vout].scriptPubKey.address];
        }
      }
    }

    for (const output of full.vout) {
      if (output.scriptPubKey && output.scriptPubKey.addresses) output.addresses = output.scriptPubKey.addresses;
      // in bitcoin core 22.0.0+ they removed `.addresses` and replaced it with plain `.address`:
      if (output?.scriptPubKey?.address) output.addresses = [output.scriptPubKey.address];
    }
    full.inputs = full.vin;
    full.outputs = full.vout;
    delete full.vin;
    delete full.vout;
    delete full.hex; // compact
    delete full.hash; // compact
    ret.push(full);
  }

  return ret;
};

// A batch the server refused (an error for the whole batch, or no reply in time: see GuardedElectrumClient.js) is asked
// again in batches of RETRY_BATCH_SIZE, and if one of those is refused too, one item per request, ONE_BY_ONE_AT_ONCE
// requests at a time. In the heavy-wallet test (2026-11-12) mainnet.foundationdevices.com refused verbose transaction
// batches of 30 and 100 but took 10, and electrum.bitaroo.net refused batches of 45 only when busy.
const RETRY_BATCH_SIZE = 10;
const ONE_BY_ONE_AT_ONCE = 10;

// How each connection's server has taken each kind of request: in the caller's batches, in batches of RETRY_BATCH_SIZE,
// or one by one. A refusal moves that kind down for the rest of the connection, so later batches go out at a size that
// worked instead of being refused first. A new connection starts with the caller's batches again.
const CALLER_BATCHES = 0;
const SMALLER_BATCHES = 1;
const ONE_BY_ONE = 2;
const batchModes = new WeakMap();

function batchModeOf(client, kind) {
  return batchModes.get(client)?.[kind] ?? CALLER_BATCHES;
}

function lowerBatchMode(client, kind, mode, error) {
  const modes = batchModes.get(client) ?? {};
  modes[kind] = Math.max(modes[kind] ?? CALLER_BATCHES, mode);
  batchModes.set(client, modes);
  const next = modes[kind] === ONE_BY_ONE ? 'asking one by one' : `asking in batches of ${RETRY_BATCH_SIZE}`;
  console.log('Electrum', kind, 'batch failed:', error?.message ?? JSON.stringify(error), '-', next);
  return modes[kind];
}

// Calls ask(item) for each item, at most `atOnce` waiting at a time, and resolves with the answers in order. The first
// failure rejects the lot, and nothing more is sent after it.
async function askAtMost(atOnce, items, ask) {
  const answers = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        answers[index] = await ask(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const workers = [];
  for (let w = 0; w < Math.min(atOnce, items.length); w++) workers.push(worker());
  await Promise.all(workers);
  return answers;
}

/**
 * Sends a batch the way the multiGet functions always have, and resolves the way the client does for one:
 * [{ param, result, error }]. A server that takes the batch gets exactly the request it always got. One that refuses it
 * gets its items again in smaller batches and then one by one (see RETRY_BATCH_SIZE). A connection that went down while
 * the batch waited isn't a refusal: that error goes to the caller as before, without asking again.
 *
 * @param kind {String} the kind of request, as batchModes keeps it
 * @param params {Array} one item per request
 * @param ask {{batch: Function, one: Function}} batch(client, params) sends a batch of the same request,
 * one(client, param) a single request for one item
 * @returns {Promise<Array>}
 */
async function batchWithRetries(kind, params, ask) {
  const client = mainClient;
  let mode = batchModeOf(client, kind);

  if (mode === CALLER_BATCHES) {
    try {
      return await ask.batch(client, params);
    } catch (error) {
      if (client.status === 0) throw error;
      // a batch no bigger than the retry size would only be asked the same way again
      mode = lowerBatchMode(client, kind, params.length > RETRY_BATCH_SIZE ? SMALLER_BATCHES : ONE_BY_ONE, error);
    }
  }

  const results = [];
  let next = 0;
  if (mode === SMALLER_BATCHES) {
    for (; next < params.length; next += RETRY_BATCH_SIZE) {
      let reply;
      try {
        reply = await ask.batch(client, params.slice(next, next + RETRY_BATCH_SIZE));
      } catch (error) {
        if (client.status === 0) throw error;
        mode = lowerBatchMode(client, kind, ONE_BY_ONE, error);
        break;
      }
      results.push(...reply);
    }
  }

  if (mode === ONE_BY_ONE) {
    const rest = params.slice(next);
    const answers = await askAtMost(ONE_BY_ONE_AT_ONCE, rest, param => ask.one(client, param));
    rest.forEach((param, index) => results.push({ param, result: answers[index] }));
  }

  return results;
}

/**
 *
 * @param addresses {Array}
 * @param batchsize {Number}
 * @returns {Promise<{balance: number, unconfirmed_balance: number, addresses: object}>}
 */
module.exports.multiGetBalanceByAddress = async function (addresses, batchsize) {
  batchsize = batchsize || 200;
  if (!mainClient) throw new Error('Electrum client is not connected');
  const ret = { balance: 0, unconfirmed_balance: 0, addresses: {} };

  const chunks = splitIntoChunks(addresses, batchsize);
  for (const chunk of chunks) {
    const scripthashes = [];
    const scripthash2addr = {};
    for (const addr of chunk) {
      const script = bitcoin.address.toOutputScript(addr);
      const hash = bitcoin.crypto.sha256(script);
      let reversedHash = Buffer.from(reverse(hash));
      reversedHash = reversedHash.toString('hex');
      scripthashes.push(reversedHash);
      scripthash2addr[reversedHash] = addr;
    }

    let balances = [];

    if (disableBatching) {
      const promises = [];
      const index2scripthash = {};
      for (let promiseIndex = 0; promiseIndex < scripthashes.length; promiseIndex++) {
        promises.push(mainClient.blockchainScripthash_getBalance(scripthashes[promiseIndex]));
        index2scripthash[promiseIndex] = scripthashes[promiseIndex];
      }
      const promiseResults = await Promise.all(promises);
      for (let resultIndex = 0; resultIndex < promiseResults.length; resultIndex++) {
        balances.push({ result: promiseResults[resultIndex], param: index2scripthash[resultIndex] });
      }
    } else {
      balances = await batchWithRetries('blockchain.scripthash.get_balance', scripthashes, {
        batch: (client, hashes) => client.blockchainScripthash_getBalanceBatch(hashes),
        one: (client, hash) => client.blockchainScripthash_getBalance(hash),
      });
    }

    for (const bal of balances) {
      if (bal.error) console.warn('multiGetBalanceByAddress():', bal.error);
      ret.balance += +bal.result.confirmed;
      ret.unconfirmed_balance += +bal.result.unconfirmed;
      ret.addresses[scripthash2addr[bal.param]] = bal.result;
    }
  }

  return ret;
};

module.exports.multiGetUtxoByAddress = async function (addresses, batchsize) {
  batchsize = batchsize || 100;
  if (!mainClient) throw new Error('Electrum client is not connected');
  const ret = {};

  const chunks = splitIntoChunks(addresses, batchsize);
  for (const chunk of chunks) {
    const scripthashes = [];
    const scripthash2addr = {};
    for (const addr of chunk) {
      const script = bitcoin.address.toOutputScript(addr);
      const hash = bitcoin.crypto.sha256(script);
      let reversedHash = Buffer.from(reverse(hash));
      reversedHash = reversedHash.toString('hex');
      scripthashes.push(reversedHash);
      scripthash2addr[reversedHash] = addr;
    }

    let results = [];

    if (disableBatching) {
      // ElectrumPersonalServer doesnt support `blockchain.scripthash.listunspent`
      // electrs OTOH supports it, but we dont know it we are currently connected to it or to EPS
      // so it is pretty safe to do nothing, as caller can derive UTXO from stored transactions
    } else {
      results = await batchWithRetries('blockchain.scripthash.listunspent', scripthashes, {
        batch: (client, hashes) => client.blockchainScripthash_listunspentBatch(hashes),
        one: (client, hash) => client.blockchainScripthash_listunspent(hash),
      });
    }

    for (const utxos of results) {
      ret[scripthash2addr[utxos.param]] = utxos.result;
      for (const utxo of ret[scripthash2addr[utxos.param]]) {
        utxo.address = scripthash2addr[utxos.param];
        utxo.txId = utxo.tx_hash;
        utxo.vout = utxo.tx_pos;
        delete utxo.tx_pos;
        delete utxo.tx_hash;
      }
    }
  }

  return ret;
};

module.exports.multiGetHistoryByAddress = async function (addresses, batchsize) {
  batchsize = batchsize || 100;
  if (!mainClient) throw new Error('Electrum client is not connected');
  const ret = {};

  const chunks = splitIntoChunks(addresses, batchsize);
  for (const chunk of chunks) {
    const scripthashes = [];
    const scripthash2addr = {};
    for (const addr of chunk) {
      const script = bitcoin.address.toOutputScript(addr);
      const hash = bitcoin.crypto.sha256(script);
      let reversedHash = Buffer.from(reverse(hash));
      reversedHash = reversedHash.toString('hex');
      scripthashes.push(reversedHash);
      scripthash2addr[reversedHash] = addr;
    }

    let results = [];

    if (disableBatching) {
      const promises = [];
      const index2scripthash = {};
      for (let promiseIndex = 0; promiseIndex < scripthashes.length; promiseIndex++) {
        index2scripthash[promiseIndex] = scripthashes[promiseIndex];
        promises.push(mainClient.blockchainScripthash_getHistory(scripthashes[promiseIndex]));
      }
      const histories = await Promise.all(promises);
      for (let historyIndex = 0; historyIndex < histories.length; historyIndex++) {
        results.push({ result: histories[historyIndex], param: index2scripthash[historyIndex] });
      }
    } else {
      results = await batchWithRetries('blockchain.scripthash.get_history', scripthashes, {
        batch: (client, hashes) => client.blockchainScripthash_getHistoryBatch(hashes),
        one: (client, hash) => client.blockchainScripthash_getHistory(hash),
      });
    }

    for (const history of results) {
      if (history.error) console.warn('multiGetHistoryByAddress():', history.error);
      ret[scripthash2addr[history.param]] = history.result || [];
      for (const result of history.result || []) {
        if (result.tx_hash) txhashHeightCache[result.tx_hash] = result.height; // cache tx height
      }

      for (const hist of ret[scripthash2addr[history.param]]) {
        hist.address = scripthash2addr[history.param];
      }
    }
  }

  return ret;
};

module.exports.multiGetTransactionByTxid = async function (txids, batchsize, verbose = true) {
  txids = txids.filter(txid => !!txid); // failsafe: removing 'undefined' or other falsy stuff from txids array
  batchsize = batchsize || 45;
  // this value is fine-tuned so althrough wallets in test suite will occasionally
  // throw 'response too large (over 1,000,000 bytes', test suite will pass
  if (!mainClient) throw new Error('Electrum client is not connected');
  const ret = {};
  txids = [...new Set(txids)]; // deduplicate just for any case

  // lets try cache first:
  const realm = await _getRealm();
  const cacheKeySuffix = verbose ? '_verbose' : '_non_verbose';
  const keysCacheMiss = [];
  for (const txid of txids) {
    const jsonString = realm.objectForPrimaryKey('Cache', txid + cacheKeySuffix); // search for a realm object with a primary key
    if (jsonString && jsonString.cache_value) {
      try {
        ret[txid] = JSON.parse(jsonString.cache_value);
      } catch (error) {
        console.log(error, 'cache failed to parse', jsonString.cache_value);
      }
    }

    if (!ret[txid]) keysCacheMiss.push(txid);
  }

  if (keysCacheMiss.length === 0) {
    return ret;
  }

  txids = keysCacheMiss;
  // end cache

  const chunks = splitIntoChunks(txids, batchsize);
  for (const chunk of chunks) {
    let results = [];

    if (disableBatching) {
      try {
        // in case of ElectrumPersonalServer it might not track some transactions (like source transactions for our transactions)
        // so we wrap it in try-catch. note, when `Promise.all` fails we will get _zero_ results, but we have a fallback for that
        const promises = [];
        const index2txid = {};
        for (let promiseIndex = 0; promiseIndex < chunk.length; promiseIndex++) {
          const txid = chunk[promiseIndex];
          index2txid[promiseIndex] = txid;
          promises.push(mainClient.blockchainTransaction_get(txid, verbose));
        }

        const transactionResults = await Promise.all(promises);
        for (let resultIndex = 0; resultIndex < transactionResults.length; resultIndex++) {
          let tx = transactionResults[resultIndex];
          if (typeof tx === 'string' && verbose) {
            // apparently electrum server (EPS?) didnt recognize VERBOSE parameter, and  sent us plain txhex instead of decoded tx.
            // lets decode it manually on our end then:
            tx = txhexToElectrumTransaction(tx);
          }
          const txid = index2txid[resultIndex];
          results.push({ result: tx, param: txid });
        }
      } catch (_) {
        if (String(_?.message ?? _).startsWith('verbose transactions are currently unsupported')) {
          // electrs-esplora. cant use verbose, so fetching txs one by one and decoding locally
          for (const txid of chunk) {
            try {
              let tx = await mainClient.blockchainTransaction_get(txid, false);
              tx = txhexToElectrumTransaction(tx);
              results.push({ result: tx, param: txid });
            } catch (error) {
              console.log(error);
            }
          }
        } else {
          // fallback. pretty sure we are connected to EPS.  we try getting transactions one-by-one. this way we wont
          // fail and only non-tracked by EPS transactions will be omitted
          for (const txid of chunk) {
            try {
              let tx = await mainClient.blockchainTransaction_get(txid, verbose);
              if (typeof tx === 'string' && verbose) {
                // apparently electrum server (EPS?) didnt recognize VERBOSE parameter, and  sent us plain txhex instead of decoded tx.
                // lets decode it manually on our end then:
                tx = txhexToElectrumTransaction(tx);
              }
              results.push({ result: tx, param: txid });
            } catch (error) {
              console.log(error);
            }
          }
        }
      }
    } else {
      results = await batchWithRetries(verbose ? 'blockchain.transaction.get verbose' : 'blockchain.transaction.get', chunk, {
        batch: (client, ids) => client.blockchainTransaction_getBatch(ids, verbose),
        one: (client, id) => getTransactionAlone(client, id, verbose),
      });
    }

    // Items the server couldn't fit in its reply: "response too large (over 1,000,000 bytes" (electrum.acinq.co, for the
    // items after a batch's reply passes 1 MB). Each is asked again on its own and raw, as before, but a few at a time
    // instead of one after another. Raw is about a tenth of the size, which matters to ElectrumX servers that slow down
    // a connection by the bytes it pulls, and some of these don't fit a reply even alone when verbose. A verbose one is
    // decoded here, as before; a raw one stays hex, as raw callers take it.
    const tooLarge = results.filter(txdata => txdata.error && txdata.error.code === -32600);
    const hexes = await askAtMost(ONE_BY_ONE_AT_ONCE, tooLarge, txdata => mainClient.blockchainTransaction_get(txdata.param, false));
    tooLarge.forEach((txdata, index) => {
      txdata.result = verbose ? txhexToElectrumTransaction(hexes[index]) : hexes[index];
    });

    for (const txdata of results) {
      ret[txdata.param] = txdata.result;
      if (ret[txdata.param]) delete ret[txdata.param].hex; // compact
    }
  }

  // in bitcoin core 22.0.0+ they removed `.addresses` and replaced it with plain `.address`:
  for (const txid of Object.keys(ret) ?? []) {
    for (const vout of ret[txid]?.vout ?? []) {
      if (vout?.scriptPubKey?.address) vout.scriptPubKey.addresses = [vout.scriptPubKey.address];
    }
  }

  // saving cache:
  realm.write(() => {
    for (const txid of Object.keys(ret)) {
      if (verbose && (!ret[txid].confirmations || ret[txid].confirmations < 7)) continue;
      // dont cache immature txs, but only for 'verbose', since its fully decoded tx jsons. non-verbose are just plain
      // strings txhex
      realm.create(
        'Cache',
        {
          cache_key: txid + cacheKeySuffix,
          cache_value: JSON.stringify(ret[txid]),
        },
        Realm.UpdateMode.Modified,
      );
    }
  });

  return ret;
};

/**
 * Removes cached raw txhexes (non-verbose) of these txids, so next time they are fetched from the server. Used when a
 * cached copy fails verification (e.g. it was saved while connected to a malicious server)
 *
 * @param txids {string[]}
 * @returns {Promise<void>}
 */
module.exports.forgetCachedTransactions = async function (txids) {
  try {
    const realm = await _getRealm();
    realm.write(() => {
      for (const txid of txids) {
        const cached = realm.objectForPrimaryKey('Cache', txid + '_non_verbose');
        if (cached) realm.delete(cached);
      }
    });
  } catch (error) {
    console.warn('forgetCachedTransactions(): failed to drop cached transactions', error);
  }
};

// One transaction asked on its own, for a batch the server refused. Still verbose when asked verbose, so its
// confirmations and times come from the server and it's cached as before. Only one too large to send verbose even alone
// is asked raw and decoded here, with confirmations and times estimated from the height its address history gave.
async function getTransactionAlone(client, txid, verbose) {
  let tx;
  try {
    tx = await client.blockchainTransaction_get(txid, verbose);
  } catch (error) {
    if (!verbose || error?.code !== -32600) throw error;
    return txhexToElectrumTransaction(await client.blockchainTransaction_get(txid, false));
  }
  // a server that can't do verbose sends the hex
  return verbose && typeof tx === 'string' ? txhexToElectrumTransaction(tx) : tx;
}

/**
 * Simple waiter till `mainConnected` becomes true (which means
 * it Electrum was connected in other function), or timeout 30 sec.
 *
 *
 * @returns {Promise<Promise<*> | Promise<*>>}
 */
module.exports.waitTillConnected = async function () {
  let waitTillConnectedInterval = false;
  let retriesCounter = 0;
  if (await isDisabled()) {
    console.warn('Electrum connections disabled by user. waitTillConnected skipping...');
    return;
  }
  return new Promise(function (resolve, reject) {
    waitTillConnectedInterval = setInterval(() => {
      if (mainConnected) {
        clearInterval(waitTillConnectedInterval);
        return resolve(true);
      }

      if (wasConnectedAtLeastOnce && mainClient.status === 1) {
        clearInterval(waitTillConnectedInterval);
        mainConnected = true;
        return resolve(true);
      }

      if (wasConnectedAtLeastOnce && retriesCounter++ >= 150) {
        // `wasConnectedAtLeastOnce` needed otherwise theres gona be a race condition with the code that connects
        // electrum during app startup
        clearInterval(waitTillConnectedInterval);
        presentNetworkErrorAlert();
        reject(new Error('Waiting for Electrum connection timeout'));
      }
    }, 100);
  });
};

// Returns the value at a given percentile in a sorted numeric array.
// "Linear interpolation between closest ranks" method
function percentile(arr, p) {
  if (arr.length === 0) return 0;
  if (typeof p !== 'number') throw new TypeError('p must be a number');
  if (p <= 0) return arr[0];
  if (p >= 1) return arr[arr.length - 1];

  const index = (arr.length - 1) * p;
  const lower = Math.floor(index);
  const upper = lower + 1;
  const weight = index % 1;

  if (upper >= arr.length) return arr[lower];
  return arr[lower] * (1 - weight) + arr[upper] * weight;
}

/**
 * The histogram is an array of [fee, vsize] pairs, where vsizen is the cumulative virtual size of mempool transactions
 * with a fee rate in the interval [feen-1, feen], and feen-1 > feen.
 *
 * @param numberOfBlocks {Number}
 * @param feeHistorgram {Array}
 * @returns {number}
 */
module.exports.calcEstimateFeeFromFeeHistorgam = function (numberOfBlocks, feeHistorgram) {
  // first, transforming histogram:
  let totalVsize = 0;
  const histogramToUse = [];
  for (const h of feeHistorgram) {
    let [fee, vsize] = h;
    let timeToStop = false;

    if (totalVsize + vsize >= 1000000 * numberOfBlocks) {
      vsize = 1000000 * numberOfBlocks - totalVsize; // only the difference between current summarized sige to tip of the block
      timeToStop = true;
    }

    histogramToUse.push({ fee, vsize });
    totalVsize += vsize;
    if (timeToStop) break;
  }

  // now we have histogram of precisely size for numberOfBlocks.
  // lets spread it into flat array so its easier to calculate percentile:
  let histogramFlat = [];
  for (const hh of histogramToUse) {
    histogramFlat = histogramFlat.concat(Array(Math.round(hh.vsize / 25000)).fill(hh.fee));
    // division is needed so resulting flat array is not too huge
  }

  histogramFlat = histogramFlat.sort(function (a, b) {
    return a - b;
  });

  return Math.round(percentile(histogramFlat, 0.5) || 1);
};

module.exports.estimateFees = async function () {
  let histogram;
  let timeoutId;
  try {
    histogram = await Promise.race([
      mainClient.mempool_getFeeHistogram(),
      new Promise(resolve => (timeoutId = setTimeout(resolve, 15000))),
    ]);
  } finally {
    clearTimeout(timeoutId);
  }

  // fetching what electrum (which uses bitcoin core) thinks about fees:
  const _fast = await module.exports.estimateFee(1);
  const _medium = await module.exports.estimateFee(18);
  const _slow = await module.exports.estimateFee(144);

  /**
   * sanity check, see
   * @see https://github.com/cculianu/Fulcrum/issues/197
   * (fallback to bitcoin core estimates)
   */
  if (!histogram || histogram?.[0]?.[0] > 1000) return { fast: _fast, medium: _medium, slow: _slow };

  // calculating fast fees from mempool:
  const fast = Math.max(2, module.exports.calcEstimateFeeFromFeeHistorgam(1, histogram));
  // recalculating medium and slow fees using bitcoincore estimations only like relative weights:
  // (minimum 1 sat, just for any case)
  const medium = Math.max(1, Math.round((fast * _medium) / _fast));
  const slow = Math.max(1, Math.round((fast * _slow) / _fast));
  return { fast, medium, slow };
};

/**
 * Returns the estimated transaction fee to be confirmed within a certain number of blocks
 *
 * @param numberOfBlocks {number} The number of blocks to target for confirmation
 * @returns {Promise<number>} Satoshis per byte
 */
module.exports.estimateFee = async function (numberOfBlocks) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  numberOfBlocks = numberOfBlocks || 1;
  const coinUnitsPerKilobyte = await mainClient.blockchainEstimatefee(numberOfBlocks);
  if (coinUnitsPerKilobyte === -1) return 1;
  return Math.round(new BigNumber(coinUnitsPerKilobyte).dividedBy(1024).multipliedBy(100000000).toNumber());
};

module.exports.serverFeatures = async function () {
  if (!mainClient) throw new Error('Electrum client is not connected');
  return mainClient.server_features();
};

module.exports.broadcast = async function (hex) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  try {
    const broadcast = await mainClient.blockchainTransaction_broadcast(hex);
    return broadcast;
  } catch (error) {
    return error;
  }
};

module.exports.broadcastV2 = async function (hex) {
  if (!mainClient) throw new Error('Electrum client is not connected');
  try {
    return await mainClient.blockchainTransaction_broadcast(hex);
  } catch (error) {
    // The connection went before the server answered: the transaction may already be on the network, so say that
    // instead of a plain failure that invites a second send. A refusal from the server is passed on as it was.
    if (isConnectionLostError(error)) throw new Error(loc.cypherbox.payments.common.broadcast_outcome_unknown);
    throw error;
  }
};

module.exports.estimateCurrentBlockheight = function () {
  if (latestBlockheight) {
    const timeDiff = Math.floor(+new Date() / 1000) - latestBlockheightTimestamp;
    const extraBlocks = Math.floor(timeDiff / (9.93 * 60));
    return latestBlockheight + extraBlocks;
  }

  const baseTs = 1587570465609; // uS
  const baseHeight = 627179;
  return Math.floor(baseHeight + (+new Date() - baseTs) / 1000 / 60 / 9.93);
};

/**
 *
 * @param height
 * @returns {number} Timestamp in seconds
 */
module.exports.calculateBlockTime = function (height) {
  if (latestBlockheight) {
    return Math.floor(latestBlockheightTimestamp + (height - latestBlockheight) * 9.93 * 60);
  }

  const baseTs = 1585837504; // sec
  const baseHeight = 624083;
  return Math.floor(baseTs + (height - baseHeight) * 9.93 * 60);
};

/**
 * One connection to the server with one certificate check, to see whether it answers and is the server meant.
 *
 * @returns {Promise<{answered: boolean, certificateRefused?: *}>} `certificateRefused`: what the socket said, when the
 *   server answered but the regular check refused its certificate
 * @throws {ServerIdentityError} when the server answers but is not the one known under this name
 */
async function testConnectionOnce(host, tcpPort, sslPort, validated, identityOptions) {
  const client = new ElectrumClient(global.net, global.tls, sslPort || tcpPort, host, sslPort ? 'tls' : 'tcp', {
    rejectUnauthorized: validated,
  });

  client.onError = () => { }; // mute
  let timeoutId = false;
  try {
    const rez = await Promise.race([
      new Promise(resolve => {
        timeoutId = setTimeout(() => resolve('timeout'), 5000);
      }),
      client.connect(),
    ]);
    if (rez === 'timeout') return { answered: false };

    await client.server_version('2.7.11', '1.4');
    await client.server_ping();
    if (sslPort) await verifyServerIdentity(client, host, sslPort, validated, identityOptions);
    return { answered: true };
  } catch (e) {
    if (e instanceof ServerIdentityError) throw e;
    return { answered: false, certificateRefused: sslPort && validated && isCertificateError(e) ? e : null };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    // close() ends the socket and then destroys it, and on Android each of those removes the native socket: the second
    // finds it gone and throws on a background thread, which crashes the app. Skipping the end leaves one removal, and
    // close() still stops the client's keep-alive and reconnecting.
    client.conn.end = () => {};
    client.close();
  }
}

/**
 * Whether the server answers and is the one meant. Over TLS the certificate gets the regular check (public authority and
 * name) and, for a server that is not built in and never passed that check, failing it none at the socket: the server
 * is then known by its public key, remembered the first time and compared ever after (electrumServerIdentity.js).
 *
 * @param host
 * @param tcpPort
 * @param sslPort
 * @param options {{userChoice?: boolean}} `userChoice`: the user has said to trust the key this server shows now, so
 *   it is remembered even when another one was (the settings screen, once it has asked)
 * @returns {Promise<boolean>} Whether provided host:port is a valid electrum server
 * @throws {ElectrumCertificateError} when the server answered but its certificate was refused, or can't be read: unlike
 *   a server that's down, that is for the user to put right, so the caller tells them apart
 * @throws {ServerIdentityError} when the server shows another key than the one remembered for it (never with
 *   `userChoice`)
 */
module.exports.testConnection = async function (host, tcpPort, sslPort, { userChoice = false } = {}) {
  const identityOptions = { builtIn: isBuiltInHost(host), userChoice };
  let certificateRefused = null;
  for (const validated of sslPort ? await validationModes(host, sslPort, identityOptions) : [false]) {
    let result;
    try {
      result = await testConnectionOnce(host, tcpPort, sslPort, validated, identityOptions);
    } catch (e) {
      if (e.change) throw e;
      certificateRefused = e;
      break;
    }
    if (result.answered) return true;
    certificateRefused = result.certificateRefused;
  }

  if (certificateRefused) throw new ElectrumCertificateError(host, sslPort, certificateRefused);
  return false;
};

/**
 * Whether any Electrum server answers now: a ping on the open connection or, when that's down, fresh connections to
 * the saved server and every built-in one at once. Once connectMain has given up, the open connection stays down until
 * the app restarts, so a ping alone would go on missing after a phone that was offline is back online. And any one
 * server can be down, so asking just one would make a phone that's online look offline, and unlock signing on it.
 */
module.exports.serverAnswers = async function () {
  let timeoutId;
  const pinged = await Promise.race([
    module.exports.ping(),
    // a connection the phone dropped without saying so can leave a ping unanswered
    new Promise(resolve => {
      timeoutId = setTimeout(() => resolve(false), 5000);
    }),
  ]);
  clearTimeout(timeoutId);
  if (pinged) return true;
  const saved = await getSavedPeer();
  const peers = [];
  for (const peer of [lastPeer, saved, ...hardcodedPeers]) {
    if (!peer || !peer.host || !(peer.tcp || peer.ssl)) continue;
    if (peers.some(p => p.host === peer.host && p.tcp === peer.tcp && p.ssl === peer.ssl)) continue;
    peers.push(peer);
  }
  return new Promise(resolve => {
    let left = peers.length;
    const missed = () => {
      left--;
      if (left === 0) resolve(false);
    };
    if (left === 0) resolve(false);
    for (const peer of peers) {
      module.exports
        .testConnection(peer.host, peer.tcp, peer.ssl)
        .then(answered => (answered ? resolve(true) : missed()))
        .catch(missed);
    }
  });
};

module.exports.forceDisconnect = () => {
  // nothing is connected after this: with the flag left on, the first socket error of the next connection (a server that
  // refuses, say) would start a reconnect loop of its own on top of connectMain's retries
  mainConnected = false;
  // an attempt under way finds another number when it comes back, and drops its connection
  connectionEpoch++;
  closeClients();
};

module.exports.setBatchingDisabled = () => {
  disableBatching = true;
};

module.exports.setBatchingEnabled = () => {
  disableBatching = false;
};
module.exports.connectMain = connectMain;
module.exports.presentNetworkErrorAlert = presentNetworkErrorAlert; // for tests
module.exports.isDisabled = isDisabled;
module.exports.setDisabled = setDisabled;
module.exports.hardcodedPeers = hardcodedPeers;
module.exports.canonicalHost = canonicalHost;
module.exports.ElectrumCertificateError = ElectrumCertificateError;
module.exports.ServerIdentityError = ServerIdentityError;
/** Whether the server over this TLS port is one known by its key: it showed a self-signed certificate when it was met. */
module.exports.isServerRememberedByKey = (host, sslPort) => isRememberedByKey(host, sslPort);
/** Forgets what is remembered about every server's certificate, so each is met as new on its next connection. */
module.exports.forgetServerIdentities = forgetServerIdentities;
// the public servers the app picks by itself; any other server is one the user typed in, their own node
module.exports.isPublicServer = host => hardcodedPeers.some(peer => peer.host === canonicalHost(host));
module.exports.ELECTRUM_HOST = ELECTRUM_HOST;
module.exports.ELECTRUM_TCP_PORT = ELECTRUM_TCP_PORT;
module.exports.ELECTRUM_SSL_PORT = ELECTRUM_SSL_PORT;
module.exports.ELECTRUM_SERVER_HISTORY = ELECTRUM_SERVER_HISTORY;

const splitIntoChunks = function (arr, chunkSize) {
  const groups = [];
  let i;
  for (i = 0; i < arr.length; i += chunkSize) {
    groups.push(arr.slice(i, i + chunkSize));
  }
  return groups;
};

const semVerToInt = function (semver) {
  if (!semver) return 0;
  if (semver.split('.').length !== 3) return 0;

  const ret = semver.split('.')[0] * 1000000 + semver.split('.')[1] * 1000 + semver.split('.')[2] * 1;

  if (isNaN(ret)) return 0;

  return ret;
};

function txhexToElectrumTransaction(txhex) {
  const tx = bitcoin.Transaction.fromHex(txhex);

  const ret = {
    txid: tx.getId(),
    hash: tx.getId(),
    version: tx.version,
    size: Math.ceil(txhex.length / 2),
    vsize: tx.virtualSize(),
    weight: tx.weight(),
    locktime: tx.locktime,
    vin: [],
    vout: [],
    hex: txhex,
    blockhash: '',
    confirmations: 0,
    time: 0,
    blocktime: 0,
  };

  // An address history gives a pending transaction height 0, or -1 while a parent is pending too. Neither is a block, so
  // -1 mustn't count as hundreds of thousands of confirmations (which also had it cached as final).
  if (txhashHeightCache[ret.txid] > 0) {
    // got blockheight where this tx was confirmed
    ret.confirmations = module.exports.estimateCurrentBlockheight() - txhashHeightCache[ret.txid];
    if (ret.confirmations < 0) {
      // ugly fix for when estimator lags behind
      ret.confirmations = 1;
    }
    ret.time = module.exports.calculateBlockTime(txhashHeightCache[ret.txid]);
    ret.blocktime = module.exports.calculateBlockTime(txhashHeightCache[ret.txid]);
  }

  for (const inn of tx.ins) {
    const txinwitness = [];
    if (inn.witness[0]) txinwitness.push(inn.witness[0].toString('hex'));
    if (inn.witness[1]) txinwitness.push(inn.witness[1].toString('hex'));

    ret.vin.push({
      txid: reverse(inn.hash).toString('hex'),
      vout: inn.index,
      scriptSig: { hex: inn.script.toString('hex'), asm: '' },
      txinwitness,
      sequence: inn.sequence,
    });
  }

  let n = 0;
  for (const out of tx.outs) {
    const value = new BigNumber(out.value).dividedBy(100000000).toNumber();
    let address = false;
    let type = false;

    if (SegwitBech32Wallet.scriptPubKeyToAddress(out.script.toString('hex'))) {
      address = SegwitBech32Wallet.scriptPubKeyToAddress(out.script.toString('hex'));
      type = 'witness_v0_keyhash';
    } else if (SegwitP2SHWallet.scriptPubKeyToAddress(out.script.toString('hex'))) {
      address = SegwitP2SHWallet.scriptPubKeyToAddress(out.script.toString('hex'));
      type = '???'; // TODO
    } else if (LegacyWallet.scriptPubKeyToAddress(out.script.toString('hex'))) {
      address = LegacyWallet.scriptPubKeyToAddress(out.script.toString('hex'));
      type = '???'; // TODO
    } else {
      address = TaprootWallet.scriptPubKeyToAddress(out.script.toString('hex'));
      type = 'witness_v1_taproot';
    }

    ret.vout.push({
      value,
      n,
      scriptPubKey: {
        asm: '',
        hex: out.script.toString('hex'),
        reqSigs: 1, // todo
        type,
        addresses: [address],
      },
    });
    n++;
  }
  return ret;
}

// exported only to be used in unit tests
module.exports.txhexToElectrumTransaction = txhexToElectrumTransaction;
