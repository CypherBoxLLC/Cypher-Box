/**
 * On-chain scan after a Bark vault restore from seed.
 *
 * bark's recovery open rebuilds VTXOs only. The vault's on-chain wallet starts empty on a seed restore and its sync
 * only queries addresses this install has revealed, so coins a previous install received (the Emergency Exit fee
 * reserve, a deposit too small to board) stayed hidden: the exit fee wallet read 0 and Emergency Exit asked to be
 * funded again. A seed restore now runs the SDK's one-time `initialScan`. These tests pin where it runs, where it
 * must not, and that a failed scan never fails the recovery.
 */

import { OnchainWallet, Wallet, WalletOpenArgs } from '@secondts/bark-react-native';

import { scanArkOnchainAfterSeedRestore } from '../../src/services/ark/onchainRestoreScan';
import { clearArkWalletHandle, createArkWallet, openArkWallet } from '../../src/services/ark/walletHandle';

jest.mock('@secondts/bark-react-native', () => ({
  __esModule: true,
  uniffiInitAsync: jest.fn(async () => undefined),
  Network: { Bitcoin: 'bitcoin' },
  Config: { create: jest.fn((o: unknown) => o) },
  OnchainWallet: { default_: jest.fn() },
  Wallet: { open: jest.fn() },
  WalletOpenArgs: { create: jest.fn((o: unknown) => o) },
}));

jest.mock('../../src/services/ark/datadir', () => ({
  __esModule: true,
  ensureArkDatadir: jest.fn(async () => '/datadir/ark'),
  arkDatadirHasWallet: jest.fn(async () => false),
  deleteArkDatadir: jest.fn(async () => undefined),
}));

jest.mock('../../src/services/ark/backgroundKeychain', () => ({
  __esModule: true,
  ensureBackgroundArkSeed: jest.fn(async () => undefined),
  recordSavedSeedConsent: jest.fn(),
  readBackgroundArkSeed: jest.fn(async () => null),
}));

jest.mock('../../src/services/ark/movementWatcher', () => ({
  __esModule: true,
  startArkMovementWatcher: jest.fn(),
  stopArkMovementWatcher: jest.fn(async () => undefined),
}));

jest.mock('../../src/stores/index', () => ({
  __esModule: true,
  zustandStorage: {
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
  },
}));

const MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

const makeOnchain = () => ({
  initialScan: jest.fn(async () => 0n),
  sync: jest.fn(async () => 0n),
});

const makeHandle = () => ({
  recoveryStatus: jest.fn(() => ({ tag: 'NotRun' })),
  recoveryReport: jest.fn(() => undefined),
});

let onchain: ReturnType<typeof makeOnchain>;
let handle: ReturnType<typeof makeHandle>;

beforeEach(() => {
  jest.clearAllMocks();
  onchain = makeOnchain();
  handle = makeHandle();
  (OnchainWallet.default_ as jest.Mock).mockResolvedValue(onchain);
  (Wallet.open as jest.Mock).mockResolvedValue(handle);
});

afterEach(async () => {
  await clearArkWalletHandle();
});

describe('restoring a vault from seed', () => {
  it('scans the on-chain wallet once, with no birthday height', async () => {
    await expect(createArkWallet(MNEMONIC, true)).resolves.toBe(handle);

    expect(onchain.initialScan).toHaveBeenCalledTimes(1);
    expect(onchain.initialScan).toHaveBeenCalledWith(undefined);
  });

  it('scans the same on-chain wallet the vault was opened with', async () => {
    await createArkWallet(MNEMONIC, true);

    const openArgs = (WalletOpenArgs.create as jest.Mock).mock.calls[0][0];
    expect(openArgs.onchain).toBe(onchain);
    expect(openArgs.skipRecovery).toBe(false);
    expect(onchain.initialScan).toHaveBeenCalled();
  });

  it('still opens the vault when the scan fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    onchain.initialScan.mockRejectedValueOnce(new Error('HTTP 429 Too Many Requests'));

    await expect(createArkWallet(MNEMONIC, true)).resolves.toBe(handle);
    expect(onchain.initialScan).toHaveBeenCalledTimes(1);

    warn.mockRestore();
  });
});

describe('opens that must not scan', () => {
  it('a brand-new vault from a fresh seed', async () => {
    await expect(createArkWallet(MNEMONIC)).resolves.toBe(handle);

    expect(onchain.initialScan).not.toHaveBeenCalled();
  });

  it('a normal open of an existing vault', async () => {
    await expect(openArkWallet(MNEMONIC)).resolves.toBe(handle);

    expect(onchain.initialScan).not.toHaveBeenCalled();
  });
});

describe('the scan helper', () => {
  it('reports each outcome', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(scanArkOnchainAfterSeedRestore(null)).resolves.toBe('no-handle');
    await expect(scanArkOnchainAfterSeedRestore(onchain as never)).resolves.toBe('scanned');
    onchain.initialScan.mockRejectedValueOnce(new Error('bad response from server'));
    await expect(scanArkOnchainAfterSeedRestore(onchain as never)).resolves.toBe('failed');

    warn.mockRestore();
  });
});
