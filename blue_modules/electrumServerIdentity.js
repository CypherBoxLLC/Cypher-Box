/**
 * Knowing an Electrum server again: which certificate check a TLS connection gets, and what is remembered about a server.
 *
 * A certificate from a public authority, issued for the name dialed, proves who answered. Many community servers, and
 * most people's own nodes, show a self-signed certificate instead, which proves nothing by itself: anyone on the network
 * path can make one. Such a server is known by its public key. The key it shows the first time is remembered, and from
 * then on only a server holding that key is talked to; a different key is not accepted until the user says so.
 *
 * What is remembered per `host:port`:
 * - `ca`: the server passed the regular check (public authority and name). It has to keep passing it: a self-signed
 *   certificate in its place is what someone posing as the server would show.
 * - otherwise the SHA-256 of the server's bare public key, in hex. Not of the certificate: a certificate renewed over the
 *   same key is the same server.
 *
 * The built-in servers are never looked up here: they get the regular check only, always.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const bitcoin = require('bitcoinjs-lib');

const ELECTRUM_SERVER_IDENTITIES = 'electrum_server_identities';
/** remembered for a server whose certificate passed the regular check, instead of a public key */
const CA = 'ca';

/**
 * The server on the other end is not the one known under this name, or can't be told. Nothing may be asked of it.
 * `change` is set when the server shows another key than the one remembered: whether to trust it is the user's call.
 */
class ServerIdentityError extends Error {
  constructor(message, change) {
    super(message);
    this.name = 'ServerIdentityError';
    /** @type {{host: string, port: string, savedPubkey: string, newPubkey: string}|undefined} */
    this.change = change;
  }
}

const serverKey = (host, port) => `${String(host).trim().toLowerCase()}:${port}`;

async function loadIdentities() {
  try {
    const identities = JSON.parse((await AsyncStorage.getItem(ELECTRUM_SERVER_IDENTITIES)) || '{}');
    return identities && typeof identities === 'object' && !Array.isArray(identities) ? identities : {};
  } catch (_) {
    return {}; // unreadable storage must not lock the user out of every server
  }
}

/** @returns {Promise<string|undefined>} `ca`, the hash of the server's public key, or nothing when the server is new */
async function getServerIdentity(host, port) {
  return (await loadIdentities())[serverKey(host, port)];
}

async function saveServerIdentity(host, port, identity) {
  const identities = await loadIdentities();
  identities[serverKey(host, port)] = identity;
  await AsyncStorage.setItem(ELECTRUM_SERVER_IDENTITIES, JSON.stringify(identities));
}

/** Forgets every server. Each is then met as new: the way back for a server whose certificate was replaced on purpose. */
async function forgetServerIdentities() {
  await AsyncStorage.removeItem(ELECTRUM_SERVER_IDENTITIES);
}

/** @returns {Promise<boolean>} whether the server is one remembered by its key, that is, a self-signed one */
async function isRememberedByKey(host, port) {
  const identity = await getServerIdentity(host, port);
  return !!identity && identity !== CA;
}

/**
 * The certificate checks to try for a server, in order. `true` is the regular one (public authority and name). `false`
 * is none at the socket: the server's key is then compared with the one remembered, in verifyServerIdentity().
 *
 * @param host {string}
 * @param port {string|number} the TLS port
 * @param options {{builtIn?: boolean, userChoice?: boolean}} `builtIn`: one of the app's own servers. `userChoice`: the
 *   user has just said to trust what this server shows now, so the key remembered for it doesn't decide
 * @returns {Promise<boolean[]>}
 */
async function validationModes(host, port, { builtIn = false, userChoice = false } = {}) {
  if (builtIn) return [true];
  const saved = await getServerIdentity(host, port);
  // for the user too: otherwise someone in the middle would only have to get the user to tap "trust"
  if (saved === CA) return [true];
  // known by its key: the regular check can only fail, and a certificate that passes it would not be this server's
  if (saved && !userChoice) return [false];
  return [true, false];
}

/** @returns {[number, number]} offset and length of the content of the DER element that starts at `offset` */
function derContent(der, offset) {
  const first = der[offset + 1];
  if (first < 0x80) return [offset + 2, first];
  const lengthBytes = first - 0x80;
  let length = 0;
  for (let i = 0; i < lengthBytes; i++) length = length * 256 + der[offset + 2 + i];
  return [offset + 2 + lengthBytes, length];
}

/**
 * Android reports the peer's public key wrapped in a SubjectPublicKeyInfo, iOS reports it bare. Unwrapped here, so the
 * same server has the same fingerprint on both.
 */
function barePubkey(key) {
  if (key.length < 4 || key[0] !== 0x30) return key; // an EC point: bare already
  const [algorithm] = derContent(key, 0);
  if (key[algorithm] !== 0x30) return key; // an RSAPublicKey: bare already
  const [algorithmContent, algorithmLength] = derContent(key, algorithm);
  const [bitString] = derContent(key, algorithmContent + algorithmLength);
  if (!(bitString + 1 < key.length)) return key; // not what it looked like
  return key.subarray(bitString + 1); // a BIT STRING starts with its count of unused bits
}

/** @returns {string} what a server with this public key (base64 as the socket reports it, or bytes) is remembered by */
function pubkeyFingerprint(pubkey) {
  const bytes = typeof pubkey === 'string' ? Buffer.from(pubkey, 'base64') : Buffer.from(pubkey);
  return bitcoin.crypto.sha256(Buffer.from(barePubkey(bytes))).toString('hex');
}

/**
 * Makes sure the TLS peer is the server meant and not someone in the middle. To be called after the server's first
 * reply (the handshake is surely over by then) and before anything about the wallet is asked of it.
 *
 * @param client {{getPeerCertificate: function(): Promise<{pubkey?: string}|null>}} the connected client
 * @param host {string}
 * @param port {string|number} the TLS port
 * @param validated {boolean} whether the certificate went through the regular check: the mode from validationModes()
 * @param options {{builtIn?: boolean, userChoice?: boolean}} as for validationModes(); with `userChoice` the key shown
 *   now is remembered even when another one was
 * @throws {ServerIdentityError}
 */
async function verifyServerIdentity(client, host, port, validated, { builtIn = false, userChoice = false } = {}) {
  const server = serverKey(host, port);
  const saved = await getServerIdentity(host, port);

  if (validated) {
    if (!builtIn && saved !== CA) await saveServerIdentity(host, port, CA);
    return;
  }

  // validationModes() never offers the unchecked mode for these; refused here as well, so this function holds alone
  if (builtIn || saved === CA) throw new ServerIdentityError(`${server} must show a certificate from a public authority`);

  let pubkey;
  try {
    pubkey = (await client.getPeerCertificate())?.pubkey;
  } catch (_) {
    // told below
  }
  if (!pubkey) throw new ServerIdentityError(`The public key of ${server} could not be read`);
  const newPubkey = pubkeyFingerprint(pubkey);

  if (saved === newPubkey) return;
  if (saved && !userChoice) {
    throw new ServerIdentityError(`${server} shows another public key than the one remembered`, {
      host: String(host).trim().toLowerCase(),
      port: String(port),
      savedPubkey: saved,
      newPubkey,
    });
  }
  // the first meeting, or the user's say-so
  await saveServerIdentity(host, port, newPubkey);
}

module.exports = {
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
};
