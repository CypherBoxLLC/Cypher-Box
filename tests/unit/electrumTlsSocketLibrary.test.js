/* global jest, describe, it, expect, beforeEach, afterEach */
/**
 * What the Electrum code does when the phone's socket library is older than it needs.
 *
 * blue_modules/tls.js opens every Electrum TLS connection with react-native-tcp-socket's connectTLS (6.x), whose socket
 * can show the server's certificate. A build made from a node_modules that still held 5.6.2 (2026-12-11: a checkout
 * whose lockfile had changed since its last `npm ci`) had no connectTLS at all, so each connection failed in the app
 * before a packet left the phone, with a TypeError that is no network error. BlueElectrum retried as for a dead server
 * and, after its five attempts, showed the "Network Error" alert naming whichever built-in server it had just dialed.
 * tls.js now says plainly what is missing and what to run, where the connection log shows it; the alert is unchanged,
 * since no server was at fault and the build itself has to be fixed (scripts/check-node-modules.js keeps such a build
 * from being made).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import loc from '../../loc';

// tests/setupAfterEnv.js keeps unit suites from building an Electrum client; this one has no network
jest.unmock('electrum-client');
jest.unmock('../../blue_modules/BlueElectrum');
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
// BlueElectrum shows no network alert while the app has no wallet: these tests are about the alert, so a wallet is there
jest.mock('../../BlueApp', () => ({ getWallets: () => [{}] }));

// react-native-tcp-socket 5.6.2 exports exactly these (src/index.js of that version): no connectTLS, no TLSSocket
const FIVE_X = {
  createServer: jest.fn(),
  createConnection: jest.fn(),
  isIP: jest.fn(),
  isIPv4: jest.fn(),
  isIPv6: jest.fn(),
  Server: class {},
  Socket: class {},
};
// 6.x adds connectTLS, whose socket shows the server's certificate
const SIX_X = { ...FIVE_X, connectTLS: jest.fn() };

const WITH_NPM_CI = /connectTLS is missing.*npm ci/;

/** blue_modules/tls.js loaded against the given react-native-tcp-socket */
function tlsOver(library) {
  let tls;
  jest.isolateModules(() => {
    jest.doMock('react-native-tcp-socket', () => library);
    tls = require('../../blue_modules/tls');
  });
  return tls;
}

const BlueElectrum = require('../../blue_modules/BlueElectrum');

const savedTls = global.tls;
let consoleLog;
let alertSpy;

beforeEach(async () => {
  FIVE_X.createConnection.mockClear();
  SIX_X.connectTLS.mockReset();
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await AsyncStorage.clear();
});

afterEach(() => {
  // the way out of the alert the user has: its Cancel resets the attempt count for the next test
  for (const [, , buttons] of alertSpy.mock.calls) buttons?.find(button => button.style === 'cancel')?.onPress();
  BlueElectrum.forceDisconnect();
  global.tls = savedTls;
  consoleLog.mockRestore();
  alertSpy.mockRestore();
});

describe('tls.js', () => {
  it('opens the connection with connectTLS, checking the certificate unless told not to', () => {
    const tls = tlsOver(SIX_X);
    const socket = () => ({ on: jest.fn(), setNoDelay: jest.fn() });
    SIX_X.connectTLS.mockImplementation(socket);
    const onConnected = () => {};

    tls.connect({ host: 'node.example', port: '50002' }, onConnected);
    expect(SIX_X.connectTLS).toHaveBeenLastCalledWith({ host: 'node.example', port: '50002', rejectUnauthorized: true }, onConnected);

    tls.connect({ host: 'node.example', port: '50002', rejectUnauthorized: false }, onConnected);
    expect(SIX_X.connectTLS).toHaveBeenLastCalledWith({ host: 'node.example', port: '50002', rejectUnauthorized: false }, onConnected);
  });

  it('over react-native-tcp-socket 5.x says what is missing and what to run, and opens nothing', () => {
    const tls = tlsOver(FIVE_X);
    expect(() => tls.connect({ host: 'node.example', port: '50002' }, () => {})).toThrow(WITH_NPM_CI);
    expect(FIVE_X.createConnection).not.toHaveBeenCalled();
  });
});

describe('BlueElectrum over react-native-tcp-socket 5.x, as the 2026-12-11 build was', () => {
  it('shows the network error alert for a built-in server after five attempts, none of which reached a socket, and the log names the cause', async () => {
    global.tls = tlsOver(FIVE_X);

    await BlueElectrum.connectMain();

    expect(FIVE_X.createConnection).not.toHaveBeenCalled();
    const failures = consoleLog.mock.calls.filter(([first]) => first === 'bad connection:');
    expect(failures.length).toBe(5);
    for (const [, , error] of failures) expect(error.message).toMatch(WITH_NPM_CI);
    // tried in turn, the fifth attempt coming back to the first server, which the alert then names
    const dialed = failures.map(([, peer]) => JSON.parse(peer).host);
    expect(new Set(dialed).size).toBe(4);
    expect(dialed[4]).toBe(dialed[0]);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message] = alertSpy.mock.calls[0];
    const peer = BlueElectrum.hardcodedPeers.find(p => p.host === dialed[4]);
    expect(title).toBe(loc.errors.network);
    expect(message).toBe(loc.formatString(loc.settings.electrum_unable_to_connect, { server: `${peer.host}:${peer.ssl}` }));
  }, 15000);

  it('no server answers the online probe either', async () => {
    global.tls = tlsOver(FIVE_X);
    expect(await BlueElectrum.serverAnswers()).toBe(false);
    expect(FIVE_X.createConnection).not.toHaveBeenCalled();
  }, 15000);
});
