/**
 * The wallet carousel with vaults only: no CoinOS, Strike or Bark.
 *
 * Home used to draw the "Unlock Lightning Wallet" card instead of the carousel whenever no Lightning wallet was
 * connected, and the carousel is the only place the USDT card lives, so a Hot Vault's USDT was never shown. Now the
 * carousel opens on that card, with the vault Receive/Send pair under it, and the USDT card is one swipe away. With
 * no Hot Vault there is no USDT card and the carousel stays empty (Home keeps its card-only layout), and with a
 * Lightning wallet the carousel is as before.
 */

import React from 'react';
import renderer, { act, ReactTestRenderer } from 'react-test-renderer';
import { Text, TouchableOpacity } from 'react-native';
import WalletsView from '../../src/screens/HomeScreen/WalletsView';
import useAuthStore from '../../src/stores/authStore';

jest.mock('@Cypher/component-library', () => ({
  Text: require('react-native').Text,
}));
jest.mock('../../loc', () => ({
  __esModule: true,
  default: {
    formatString: (text: string) => text,
    getLanguage: () => 'en',
    cypherbox: {
      home: { receive: 'receive', send: 'send' },
      home_lists: {
        wallets_view: new Proxy({}, { get: (_target: object, key: string | symbol) => String(key) }),
      },
    },
  },
}));
jest.mock('@Cypher/components', () => {
  const { createElement } = require('react');
  const RN = require('react-native');
  const card = (name: string) => () => createElement(RN.Text, null, name);
  return {
    ArkWallet: card('ark card'),
    CircularView: card('circular card'),
    CoinosWallet: card('coinos card'),
    StrikeDollarWallet: card('fiat card'),
    StrikeWallet: card('strike card'),
    UsdtWallet: card('usdt card'),
    GradientView: ({ onPress, children }: any) => createElement(RN.TouchableOpacity, { onPress }, children),
    GradientButtonWithShadow: ({ title }: any) => createElement(RN.Text, null, title),
  };
});
jest.mock('../../src/screens/HomeScreen/CreateLightningAccount', () => {
  const { createElement } = require('react');
  const RN = require('react-native');
  return {
    __esModule: true,
    CAROUSEL_SLOT_HEIGHT: 143,
    default: ({ onPress, height }: any) =>
      createElement(
        RN.TouchableOpacity,
        { onPress, testID: 'unlock-lightning', style: { height } },
        createElement(RN.Text, null, 'unlock lightning'),
      ),
  };
});
jest.mock('@Cypher/components/RefreshWaitBanner', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@Cypher/services/ark', () => ({
  ARK_REFRESH_MIN_SATS: 500,
  FEATURE_ARK_ENABLED: true,
  areBgNotificationsEnabled: () => new Promise(() => {}),
  blocksToDays: (blocks: number) => blocks / 144,
  cancelArkPendingRound: jest.fn(),
  isVtxoMidRound: () => false,
  sumMidRoundVtxos: () => ({ count: 0, sats: 0 }),
}));
jest.mock('@Cypher/services/ark/chainTipFreshness', () => ({
  deriveVaultConnectivity: () => ({ level: 'green' }),
}));
jest.mock('@Cypher/services/tron/config', () => ({
  isUsdtAvailable: () => true,
}));
jest.mock('@Cypher/services/tron/account', () => ({
  walletCanHoldUsdt: (wallet: any) => !!wallet?.secret,
}));
jest.mock('@Cypher/custom-hooks/useRegionGate', () => ({
  __esModule: true,
  default: () => 0,
}));
jest.mock('@Cypher/helpers', () => ({ dispatchNavigate: jest.fn() }));
jest.mock('@Cypher/custom-hooks', () => ({
  CarouselPageVisibilityContext: require('react').createContext(true),
}));
jest.mock('@Cypher/style-guide/screenWidth', () => ({
  __esModule: true,
  default: 400,
}));
jest.mock('react-native-simple-toast', () => ({ show: jest.fn(), SHORT: 0 }));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
}));
jest.mock('../../src/stores/authStore', () => {
  const state: any = {
    allBTCWallets: [],
    isAuth: false,
    isStrikeAuth: false,
    isArkAuth: false,
    arkVtxos: null,
    arkChainTipHeight: null,
    arkRefreshingVtxoIds: [],
    arkPendingRoundFirstSeen: {},
    arkBalanceDetail: null,
    arkIosBackupReminderActive: false,
    arkRefreshStuck: null,
    arkExitFeeReserveSats: 0,
    arkExitRecommendedReserveSats: 0,
    setWalletTab: jest.fn(),
    setArkPendingOnchainRecoverOpen: jest.fn(),
    setArkExitFeeReserveSats: jest.fn(),
  };
  const useStore: any = (select?: (s: any) => any) => (select ? select(state) : state);
  useStore.getState = () => state;
  return { __esModule: true, default: useStore };
});

const hotVault = { secret: 'abandon '.repeat(11) + 'about' };

const refRBSheet = { current: { open: jest.fn() } };
const refSendRBSheet = { current: { open: jest.fn() } };
const setReceiveType = jest.fn();
const onPageChange = jest.fn();
const onCreateLightning = jest.fn();

const props = {
  balance: 0,
  coldStorageWallet: null,
  isLoading: false,
  matchedRate: 0,
  currency: 'USD',
  convertedRate: 0,
  refRBSheet,
  refSendRBSheet,
  refSwapRBSheet: { current: null },
  setReceiveType,
  strikeBalance: 0,
  onPageChange,
  onCreateLightning,
};

const store = () => useAuthStore.getState() as any;
let tree: ReactTestRenderer | null = null;

function openHome(wallet: any) {
  act(() => {
    tree = renderer.create(<WalletsView {...props} wallet={wallet} />);
  });
  return tree!.root;
}

const texts = () =>
  tree!.root
    .findAllByType(Text)
    .map(t => t.props.children)
    .filter(c => typeof c === 'string');
const lastPage = () => onPageChange.mock.calls[onPageChange.mock.calls.length - 1];
const press = (text: string) => {
  const button = tree!.root.findAll(
    node => node.type === TouchableOpacity && node.findAll(child => child.props.children === text).length > 0,
  );
  expect(button).toHaveLength(1);
  act(() => button[0].props.onPress());
};

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  jest.clearAllMocks();
  Object.assign(store(), {
    allBTCWallets: [],
    isAuth: false,
    isStrikeAuth: false,
    isArkAuth: false,
  });
});

describe('a Hot Vault and no Lightning wallet', () => {
  it('opens on the Unlock Lightning card, with the USDT card one swipe away', () => {
    openHome(hotVault);
    expect(lastPage()).toEqual([0, 2, ['lightning', 'usdt']]);
    expect(texts()).toEqual(expect.arrayContaining(['unlock lightning', 'usdt card']));
    expect(texts()).not.toEqual(expect.arrayContaining(['coinos card', 'strike card', 'ark card', 'fiat card']));
  });

  it('gives the card the fixed slot height the carousel needs', () => {
    const root = openHome(hotVault);
    expect(root.findByProps({ testID: 'unlock-lightning' }).props.style).toEqual({ height: 143 });
  });

  it('opens the provider picker from the card', () => {
    openHome(hotVault);
    press('unlock lightning');
    expect(onCreateLightning).toHaveBeenCalledTimes(1);
  });

  it('keeps the vault Receive and Send pair under the card', () => {
    openHome(hotVault);
    press('receive');
    expect(setReceiveType).toHaveBeenCalledWith(true);
    expect(refRBSheet.current.open).toHaveBeenCalledTimes(1);
    press('send');
    expect(refSendRBSheet.current.open).toHaveBeenCalledTimes(1);
  });
});

describe('no wallet at all', () => {
  it('shows nothing: Home draws the Unlock Lightning card itself', () => {
    openHome(null);
    expect(lastPage()).toEqual([0, 0, []]);
    expect(texts()).not.toEqual(expect.arrayContaining(['unlock lightning', 'usdt card']));
  });
});

describe('a Lightning wallet and a Hot Vault', () => {
  it('shows the wallet card, not the Unlock Lightning card, with USDT after it', () => {
    Object.assign(store(), { allBTCWallets: ['COINOS'], isAuth: true });
    openHome(hotVault);
    expect(lastPage()).toEqual([0, 2, ['lightning', 'usdt']]);
    expect(texts()).toEqual(expect.arrayContaining(['coinos card', 'usdt card']));
    expect(texts()).not.toEqual(expect.arrayContaining(['unlock lightning']));
  });
});
