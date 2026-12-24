/**
 * @fileOverview adapter for ReactNative TCP module
 * This module mimics the nodejs tls api and is intended to work in RN environment.
 * @see https://github.com/Rapsssito/react-native-tcp-socket
 */

import TcpSocket from 'react-native-tcp-socket';

/**
 * Constructor function. Mimicking nodejs/tls api
 *
 * @constructor
 */
function connect(config, callback) {
  // react-native-tcp-socket 5.x has no connectTLS (nor getPeerCertificate): a node_modules older than package.json, which a
  // checkout gets when the lockfile changes under an installed node_modules. A build from one reaches no Electrum server
  // (2026-12-11), and would say so as a TypeError in the connection log; said plainly here instead, with the way out
  if (typeof TcpSocket.connectTLS !== 'function') {
    throw new Error(
      'react-native-tcp-socket 6 or newer is needed for TLS connections (connectTLS is missing): node_modules is out of date, run npm ci and, for iOS, pod install',
    );
  }
  // connectTLS() rather than createConnection({ tls: true }): the socket it returns can show the server's certificate
  // (getPeerCertificate()), which is what a self-signed server is recognised by (electrumServerIdentity.js)
  const client = TcpSocket.connectTLS(
    {
      port: config.port,
      host: config.host,
      // checked unless the caller says not to, as node's tls.connect() does: the certificate must come from an authority
      // the phone trusts and name the host (on Android the name only with the patch in scripts/fix-compile-sdk.sh)
      rejectUnauthorized: config.rejectUnauthorized !== false,
    },
    callback,
  );

  // defaults:
  this._noDelay = true;

  // functions not supported by RN module, yet:
  client.setTimeout = () => {};
  client.setEncoding = () => {};
  client.setKeepAlive = () => {};

  // we will save `noDelay` and proxy it to socket object when its actually created and connected:
  const realSetNoDelay = client.setNoDelay; // reference to real setter
  client.setNoDelay = noDelay => {
    this._noDelay = noDelay;
  };

  client.on('connect', () => {
    realSetNoDelay.apply(client, [this._noDelay]);
  });

  return client;
}

module.exports.connect = connect;
