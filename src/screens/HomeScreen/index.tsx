import React, { useCallback, useContext, useEffect, useReducer, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Image, Linking, Platform, RefreshControl, StyleSheet, TouchableOpacity, useWindowDimensions, View } from "react-native";
import SimpleToast from "react-native-simple-toast";
import styles from "./styles";
import {
  useFocusEffect,
  useNavigation,
  useRoute,
} from "@react-navigation/native";
import { TabView, SceneMap } from 'react-native-tab-view';
import { scanQrHelper } from "../../../helpers/scan-qr";
import DeeplinkSchemaMatch from "../../../class/deeplink-schema-match";
import triggerHapticFeedback, {
  HapticFeedbackTypes,
} from "../../../blue_modules/hapticFeedback";
import { CoinOSSmall, PlusNew } from "@Cypher/assets/images";
import {
  BlackBGView,
  CircularView,
  GradientButtonWithShadow,
  GradientCard,
  GradientCardWithShadow,
  GradientText,
  GradientView,
  SavingVault,
  StrikeDollarWallet,
} from "@Cypher/components";
import { ScreenLayout, Text } from "@Cypher/component-library";
import { dispatchNavigate, isIOS } from "@Cypher/helpers";
import { Shadow } from "react-native-neomorph-shadows";
import { colors, heights, shadow } from "@Cypher/style-guide";
import RBSheet from 'react-native-raw-bottom-sheet';
import LinearGradient from "react-native-linear-gradient";
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { homeTopGap } from './topGap';
import ReceivedList from "./ReceivedList";
import useAuthStore from "@Cypher/stores/authStore";
import { isCoinosAllowed, isStrikeAllowed } from "@Cypher/services/featureFlags";
import { expireStrikeSession } from "@Cypher/services/sessionExpiry";
import { useArkSync, useArkRestoreOnBoot, useArkExitDestinationBackfill, useArkPushTokenBackfill, useArkoorReceivePrompt, useRegionGate } from "@Cypher/custom-hooks";
import { processHotVaultTxsForActivity } from "@Cypher/services/hotVaultActivityDiff";
import { processStrikeInvoicesForActivity } from "@Cypher/services/strikeActivityDiff";
import { bitcoinRecommendedFee, createInvoice, getInvoiceByLightening, getMe, getTransactionHistory, refreshCoinOSToken } from "@Cypher/api/coinOSApis";
import { btc, btcUnit, formatNumber, SATS } from "@Cypher/helpers/coinosHelper";
import { normalizeSendDestination } from "@Cypher/helpers/bitcoinAddress";
import { AbstractWallet, HDSegwitBech32Wallet, HDSegwitP2SHWallet } from "../../../class";
import loc, { formatBalance, formatBalanceWithoutSuffix } from '../../../loc';
import { initialState, walletReducer } from "../../../screen/wallets/add";
import { BlueStorageContext } from '../../../blue_modules/storage-context';
import AsyncStorage from "@react-native-async-storage/async-storage";
import { startsWithLn } from "../Send";
import screenHeight from "@Cypher/style-guide/screenHeight";
import { getFiatRate } from "../../../models/fiatUnit";
import screenWidth from "@Cypher/style-guide/screenWidth";
import { convertFiatToUSD, fetchedRate, mostRecentFetchedRate } from "../../../blue_modules/currency";
import { getBalances, getStrikeRates } from "@Cypher/api/strikeAPIs";
import ReceivedListNew from "./ReceivedListNew";
import { connect as connectCoinosSocket, disconnect as disconnectCoinosSocket, setOnPaymentReceived, registerPushToken, setUsername as setCoinosUsername } from "@Cypher/services/coinosSocket";
import Header from "./Header";
import BalanceView from "./BalanceView";
import BottomBar from "./BottomBar";
import SigningHome from "../SigningHome";
import { daySituation, type HomeNotice } from "@Cypher/services/homeNotices";
const A = require('../../../blue_modules/analytics');
import CreateLightningAccount from "./CreateLightningAccount";
import VaultReceiveSendRow from "./CreateLightningAccount/VaultReceiveSendRow";
import { isUsdtAvailable } from "@Cypher/services/tron/config";
import { walletCanHoldUsdt } from "@Cypher/services/tron/account";
import WalletsView, { WalletsViewHandle } from "./WalletsView";
import SendListNew from "./SendListNew";
import TopupList from "./TopupList";
import WithdrawList from "./WithdrawList";
import SwapSheet from "./SwapSheet";
import { FiatUnit, FiatUnitType } from "models/fiatUnit";
import untypedFiatUnit from '../../../models/fiatUnits.json';

// iOS: ScreenLayout pads only the sides; Home's top padding comes from homeTopGap (see topGap.ts).
const HOME_IOS_EDGES = ['right', 'left'];

interface Props {
  route: any;
}

// The Strike OAuth config that used to sit here fed a login handler that no
// control ever called. Both are gone; CheckingAccountLogin owns the single
// Strike login, and this screen reaches it via dispatchNavigate.

export const calculatePercentage = (withdrawThreshold: number, reserveAmount: number) => {
  const threshold = Number(withdrawThreshold);
  const reserve = Number(reserveAmount);

  const percentage = (threshold / (threshold + reserve)) * 100;
  return Math.min(percentage, 100);
};

export function calculateBalancePercentage(balance: number, withdrawThreshold: number, reserveAmount: number) {
  const total = withdrawThreshold + reserveAmount;

  if (total === 0) {
    return 0; // Prevent division by zero
  }

  const percentage = (balance / total) * 100;
  const resPercentage = percentage > 100 ? 100 : percentage;
  return parseFloat(resPercentage.toFixed(2)); // Return percentage rounded to 2 decimal places
}

/**
 * Per-platform spacing value for the Home wallet cluster.
 *
 * The per-combination offsets below were measured and tuned on an iPhone, and
 * they are not platform-neutral: Android composes the same carousel at a
 * different height, so the iPhone numbers visibly mis-space it. Rather than
 * re-tune nine constants twice, each value carries the Android number it had
 * before the iOS pass, so Android stays byte-for-byte as it shipped in 0.1.10
 * and only iOS moves.
 *
 * If you re-tune iOS, do NOT change the second argument without measuring on
 * an Android device. It is a record of what shipped, not a guess.
 */
const homeLift = (ios: number, android: number): number =>
    Platform.OS === 'ios' ? ios : android;

function formatStrikeNumber(num: number) {
  const millions = num / 1000000;
  return `${millions.toFixed(1)}M`;
}

/**
 * Find the hot Bitcoin wallet that should back the Hot Vault when the saved
 * `walletID` pointer no longer resolves to a wallet (an orphaned vault).
 *
 * Background: Cypher Box exposes a single hot vault, but it's stored as an
 * ordinary BlueWallet wallet and tracked only by `walletID` in the persisted
 * auth store. If that pointer drifts out of sync with the wallet that's still
 * in BlueApp (a `getID()` change across an app update, or any error that
 * re-points/blanks it), the home screen finds nothing and drops the user on
 * the empty "Create/Unlock Hot Vault" card even though the wallet, and its
 * funds, are right there. This re-discovers it so the UI can self-heal.
 *
 * Selection:
 *  - type must be the one Cypher Box creates for a hot vault
 *    (HDSegwitBech32Wallet / BIP84). This cleanly excludes the cold vault,
 *    which is a watch-only wallet (watch-only stores its xpub in `secret`,
 *    so filtering on `secret` would NOT exclude it — type is the right key).
 *  - never the cold-storage wallet id.
 *  - normally exactly one candidate. If an error left several, prefer one
 *    with a balance or transaction history; otherwise the first.
 *
 * Returns undefined when there's genuinely no hot wallet to adopt — the
 * "Create Hot Vault" card is then correct.
 */
function findOrphanHotVaultWallet(
  allWallets: AbstractWallet[],
  coldStorageID: string | undefined,
): AbstractWallet | undefined {
  const candidates = (allWallets || []).filter((w) => {
    try {
      return !!w && w.type === HDSegwitBech32Wallet.type && w.getID() !== coldStorageID;
    } catch {
      return false;
    }
  });
  if (candidates.length <= 1) return candidates[0];
  // Multiple hot wallets — only reachable through an error path. Prefer the
  // one that actually holds/held funds so we don't surface an empty stray.
  const used = candidates.find((w) => {
    try {
      const bal = Number((w as any).getBalance?.() ?? 0);
      const txs =
        typeof (w as any).getTransactions === 'function'
          ? (w as any).getTransactions().length
          : 0;
      return bal > 0 || txs > 0;
    } catch {
      return false;
    }
  });
  return used ?? candidates[0];
}

export default function HomeScreen({ route }: Props) {
  const { navigate } = useNavigation();
  const routeName = useRoute().name;
  // iOS: the gap under the status bar and notch, never below the one measured at launch (see topGap.ts)
  const iosTopGap = homeTopGap(useSafeAreaInsets().top);
  const [state, dispatch] = useReducer(walletReducer, initialState);
  const label = state.label;
  const { addWallet, saveToDisk, isAdvancedModeEnabled, wallets, sleep, isElectrumDisabled, startAndDecrypt, setWalletsInitialized } = useContext(BlueStorageContext);
  const { signingMode, isAuth, isStrikeAuth, isArkAuth, strikeToken, walletTab, allBTCWallets, setAllBTCWallets, withdrawStrikeThreshold, reserveStrikeAmount, strikeUser, strikeMe, strikeCurrency, setStrikeCurrency, setWalletTab, setStrikeUser, walletID, setWalletID, coldStorageWalletID, token, user, withdrawThreshold, reserveAmount, vaultTab, setUser, setVaultTab, matchedRateStrike, setMatchedRateStrike, arkBalance } = useAuthStore();
  // Ark boot restore: reopens the wallet from on-disk state (datadir +
  // Keychain mnemonic) once per mount, and reconciles zustand so the
  // carousel reflects reality. Handles Metro reload + zustand/disk drift.
  useArkRestoreOnBoot();
  // Ark sync: starts automatically when isArkAuth flips true. Runs an
  // initial fetch + 30s interval + foreground-kick for balance / vtxos /
  // chain tip. No-op when Ark isn't set up.
  const arkSync = useArkSync();
  // Ark exit-destination backfill: derives the reserved-slot address from
  // the Hot Vault and writes it to `arkExitDestinationAddress` if unset.
  // Reactive so it covers create / recover / existing-user upgrade paths
  // with a single mount. No-op once the destination is set or when there
  // is no Hot Vault.
  useArkExitDestinationBackfill();
  // Ark push-token backfill: mints the expiry-wake push token when the
  // reminders flag is on but no token exists. `arkBgRefreshEnabled`
  // defaults to true, and the only other minting call site fires on the
  // transition to on, so every pre-existing wallet has the flag set and no
  // token, leaving the unattended refresh permanently dark. Additive and
  // idempotent: no-op once a token exists.
  useArkPushTokenBackfill();
  // Arkoor receive prompt: detects new arkoor VTXOs (Lightning receives
  // typically materialise as arkoor with a ~3-day TTL the SDK doesn't
  // surface as expiryHeight) and shows a one-time educational popup +
  // schedules a 24h-before-expiry OS push. Opt-out via Vault tab toggle.
  useArkoorReceivePrompt();
  // Re-render when the App Store storefront resolves after launch, so the
  // Strike/CoinOS gates read later in render reflect the real region.
  useRegionGate();
  // const [storage, setStorage] = useState<number>(-1);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [carouselPage, setCarouselPage] = useState(0);
  const [carouselTotal, setCarouselTotal] = useState(0);
  const [carouselKinds, setCarouselKinds] = useState<Array<'fiat' | 'lightning' | 'ark' | 'usdt'>>([]);
  const walletsViewRef = useRef<WalletsViewHandle>(null);
  // Smooth entrance animation — fires every time HomeScreen gains focus,
  // not just on first mount. Without this, navigating back from another
  // screen pops the wallet/vault carousels in instantly which reads as
  // choppy. Opacity 0→1 + a small upward drift gives an iOS-style fade-in
  // that takes the edge off the layout settle.
  //
  // JS driver, not the native one. Under Fabric (RN 0.77, iOS) a natively
  // driven opacity belongs to the animation: React's later commits no longer
  // reach the view, yet a size change of that view still repaints it with
  // React's last committed opacity (RCTViewComponentView invalidateLayer),
  // which mid-fade is a stale 0. On a cold launch the Lightning/Bark carousel
  // receives its cards just after the fade's last native frame, its wrapper
  // grows, gets repainted at opacity 0 and stays invisible: a blank gap
  // where the Bark Vault card should be. Transform has the same flaw on a
  // size change (updateLayoutMetrics). With the JS driver React is the only
  // writer of both, so a resize always repaints the current value. The
  // trade-off: the 320ms fade can stutter while the JS thread is busy.
  const enterAnim = useRef(new Animated.Value(0)).current;
  const enterTranslate = enterAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [12, 0], // 12pt drift up — subtle, matches iOS push transition
  });

  useFocusEffect(
    useCallback(() => {
      enterAnim.setValue(0);
      Animated.timing(enterAnim, {
        toValue: 1,
        duration: 320,
        easing: Easing.out(Easing.cubic),
        // See the comment above enterAnim before switching this back.
        useNativeDriver: false,
      }).start();
    }, [enterAnim])
  );
  const [balance, setBalance] = useState(0);
  const [strikeBalance, setStrikeBalance] = useState(0);
  const [currency, setCurrency] = useState('USD');
  const [convertedRate, setConvertedRate] = useState(0);
  const [convertedStrikeRate, setConvertedStrikeRate] = useState(0);
  const [matchedRate, setMatchedRate] = useState(0);
  const [matchedRateBTC, setMatchedRateBTC] = useState(0); // USD-per-BTC for vault screens
  const [refreshing, setRefreshing] = useState(false);
  const [payment, setPayments] = useState([])
  const [wt, setWt] = useState<number>();
  const [isWithdraw, setIsWithdraw] = useState<boolean>(true);
  const [isAllDone, setIsAllDone] = useState<boolean>(false);
  const [wallet, setWallet] = useState(undefined);
  const [balanceVault, setBalanceVault] = useState<string | false | undefined>("");
  const [balanceWithoutSuffix, setBalanceWithoutSuffix] = useState()
  const [coldStorageWallet, setColdStorageWallet] = useState(undefined);
  const [ColdStorageBalanceVault, setColdStorageBalanceVault] = useState<string | false | undefined>("");
  const [coldStorageBalanceWithoutSuffix, setColdStorageBalanceWithoutSuffix] = useState()
  const [recommendedFee, setRecommendedFee] = useState<any>();
  const [vaultAddress, setVaultAddress] = useState('')
  const [coldStorageAddress, setColdStorageAddress] = useState('')
  const [hasSavingVault, setHasSavingVault] = useState<boolean | null>()
  const [hasColdStorage, setHasColdStorage] = useState<boolean>(false);
  const [sendAddress, setSendAddress] = useState<any>()
  const [isWalletLoaded, setIsWalletLoaded] = useState(true);
  const [isColdWalletLoaded, setIsColdWalletLoaded] = useState(true);
  const [receiveType, setReceiveType] = useState(false);
  const [strikeConvertedBalance, setStrikeConvertedBalance] = useState(0);
  const refRBSheet = useRef<any>(null);
  const refSendRBSheet = useRef<any>(null);
  const reopenSendSheet = useRef(false);
  const refWithdrawRBSheet = useRef<any>(null);
  const refTopupRBSheet = useRef<any>(null);
  const refSwapRBSheet = useRef<any>(null);
  const [receivedListSecondTab, setReceivedListSecondTab] = useState(false);
  const [initialVaultType, setInitialVaultType] = useState<'hot' | 'cold' | null>(null);

  // Sync local currency state with store's strikeCurrency
  useEffect(() => {
    if (strikeCurrency) {
      setCurrency(strikeCurrency);
    }
  }, [strikeCurrency]);

  const getWalletID = async () => {
    try {
      return await AsyncStorage.getItem('wallet@ID');
    } catch (error) {
      console.error('Error getting auth token from AsyncStorage:', error);
      throw error;
    }
  };

  useFocusEffect(
    useCallback(() => {
      if (route?.params?.isComplete) setIsAllDone(true);
      if (!coldStorageWalletID) setColdStorageWallet(undefined)
      if (!walletID) setWallet(undefined)

      // Handle address selected from WalletAddresses screen
      if (route?.params?.selectedVaultAddress) {
        const addr = route.params.selectedVaultAddress;
        const type = route.params.selectedVaultType as 'hot' | 'cold';
        if (type === 'cold') {
          setColdStorageAddress(addr);
        } else {
          setVaultAddress(addr);
        }
        setInitialVaultType(type);
        // Open the receive popup with the selected address
        setTimeout(() => {
          refRBSheet?.current?.open();
          // Clear after popup is open so it doesn't affect future opens
          setTimeout(() => setInitialVaultType(null), 500);
        }, 300);
        // Clear the param so it doesn't re-trigger
        if (route.params) {
          route.params.selectedVaultAddress = undefined;
          route.params.selectedVaultType = undefined;
        }
      }
    }, [wallet, coldStorageWalletID, walletID, route?.params?.selectedVaultAddress]),
  );

  useFocusEffect(
    useCallback(() => {
      if (reopenSendSheet.current) {
        reopenSendSheet.current = false;
        setTimeout(() => refSendRBSheet?.current?.open(), 300);
      }
    }, []),
  );

  const getWallet = async () => {
    try {
      // Resolve the hot vault by its saved pointer. If the pointer is missing
      // or no longer matches any wallet (orphaned vault — see
      // findOrphanHotVaultWallet), self-heal by adopting the hot wallet that's
      // still in BlueApp instead of dropping the user on the empty "create"
      // card. setWalletID persists the re-link and re-fires this effect; we
      // also keep the adopted wallet for this pass so the card fills now.
      let walletTemp = walletID
        ? wallets.find((w: AbstractWallet) => w.getID() === walletID)
        : undefined;
      if (!walletTemp) {
        const adopted = findOrphanHotVaultWallet(wallets, coldStorageWalletID);
        if (adopted) {
          console.log(
            '[HotVault adopt] walletID', walletID || '(none)',
            'did not resolve; adopting orphaned hot wallet', adopted.getID(),
          );
          setWalletID(adopted.getID());
          walletTemp = adopted;
        }
      }
      if (!walletTemp) {
        if (walletID) console.warn('Wallet not found for ID:', walletID);
        setIsAllDone(false);
        return;
      }

      // Subscribe vault addresses to GroundControl for push notifications
      try {
        const Notifications = require('../../../blue_modules/notifications').default;
        const pushTokenData = await Notifications.getPushToken();
        if (__DEV__) console.log('[GroundControl] Push token:', pushTokenData);
        
        // Best-effort subscription. A missing push token must NEVER gate vault
        // rendering -- it only skips this subscription. This block used to
        // `return` on a missing token, which left every user without
        // notifications stuck on "Unlock Hot Vault" even though the wallet was
        // resolved. setWallet / setHasSavingVault below now always run.
        if (pushTokenData?.token && pushTokenData?.os) {
          const externalAddresses = typeof walletTemp.getAllExternalAddresses === 'function' ? walletTemp.getAllExternalAddresses() : [];
          const internalAddresses = typeof walletTemp.getAllInternalAddresses === 'function' ? walletTemp.getAllInternalAddresses() : [];
          const allAddresses = [...externalAddresses, ...internalAddresses];
          if (__DEV__) console.log('[GroundControl] Subscribing addresses:', allAddresses.length, allAddresses.slice(0, 2));
          if (allAddresses.length > 0) {
            await Notifications.majorTomToGroundControl(allAddresses, [], []);
            if (__DEV__) console.log('[GroundControl] Subscribed hot vault addresses:', allAddresses.length);
          }
        } else if (__DEV__) {
          console.log('[GroundControl] No push token - skipping subscription (vault still renders)');
        }
      } catch (notifyErr) {
        console.warn('[GroundControl] Failed to subscribe addresses:', notifyErr);
      }
      const balanceTemp = !walletTemp?.hideBalance && formatBalance(walletTemp?.getBalance(), walletTemp?.getPreferredBalanceUnit(), true);
      const balanceWithoutSuffixTemp = !walletTemp?.hideBalance && formatBalanceWithoutSuffix(Number(walletTemp?.getBalance()), walletTemp?.getPreferredBalanceUnit(), true);
      await walletTemp.fetchBalance()
      setWallet(walletTemp);
      setBalanceWithoutSuffix(balanceWithoutSuffixTemp)
      setBalanceVault(balanceTemp)
      const hasVault = walletTemp.secret ? true : false;
      setHasSavingVault(hasVault)
      // Activity log: diff the wallet's tx list for new on-chain receives.
      // Failure is non-fatal — the rest of the home screen renders fine
      // and the next refresh tick will retry.
      processHotVaultTxsForActivity(walletTemp as any).catch(diffErr => {
        if (__DEV__) console.warn('[Activity] hot-vault tx diff failed:', diffErr);
      });
      if (wallets && walletID) {
        setIsAllDone(!!walletTemp);
      } else {
        setIsAllDone(false)
      }
    } catch (error) {
      console.error('Error getting wallet:', error);
    } finally {
      setIsWalletLoaded(false);
    }
  }

  const getColdStorageWallet = async () => {
    try {
      // const allWallets = wallets.concat(false);
      const walletTemp = wallets.find((w: AbstractWallet) => w.getID() === coldStorageWalletID);
      if (!walletTemp) {
        console.warn('Cold storage wallet not found for ID:', coldStorageWalletID);
        setIsAllDone(false);
        return;
      }

      // Subscribe cold storage addresses to GroundControl for push notifications
      try {
        const Notifications = require('../../../blue_modules/notifications').default;
        const pushTokenData = await Notifications.getPushToken();
        
        // Best-effort subscription; a missing push token must NEVER gate vault
        // rendering (see getWallet). setColdStorageWallet / setHasColdStorage
        // below now always run.
        if (pushTokenData?.token && pushTokenData?.os) {
          const externalAddresses = walletTemp.getAllExternalAddresses ? walletTemp.getAllExternalAddresses() : [];
          const internalAddresses = walletTemp.getAllInternalAddresses ? walletTemp.getAllInternalAddresses() : [];
          const allAddresses = [...externalAddresses, ...internalAddresses];
          if (__DEV__) console.log('[GroundControl] Subscribing cold storage addresses:', allAddresses.length);
          if (allAddresses.length > 0) {
            await Notifications.majorTomToGroundControl(allAddresses, [], []);
            if (__DEV__) console.log('[GroundControl] Subscribed cold storage addresses:', allAddresses.length);
          }
        } else if (__DEV__) {
          console.log('[GroundControl] No push token - skipping cold subscription (vault still renders)');
        }
      } catch (notifyErr) {
        console.warn('[GroundControl] Failed to subscribe cold storage addresses:', notifyErr);
      }
      const balanceTemp = !walletTemp?.hideBalance && formatBalance(walletTemp?.getBalance(), walletTemp?.getPreferredBalanceUnit(), true);
      const balanceWithoutSuffixTemp = !walletTemp?.hideBalance && formatBalanceWithoutSuffix(Number(walletTemp?.getBalance()), walletTemp?.getPreferredBalanceUnit(), true);
      await walletTemp.fetchBalance()
      setColdStorageWallet(walletTemp);
      setColdStorageBalanceWithoutSuffix(balanceWithoutSuffixTemp)
      setColdStorageBalanceVault(balanceTemp)
      const hasVault = walletTemp.secret ? true : false;
      setHasColdStorage(hasVault)
      if (wallets && coldStorageWalletID) {
        setIsAllDone(!!walletTemp);
      } else {
        setIsAllDone(false)
      }  
    } catch (error) {
      console.error('Error getting wallet:', error);
    } finally {
      setIsColdWalletLoaded(false);
    }
  }

  // useEffect(() => {
  //   successfullyAuthenticated();
  // }, [])

  const loadStrikeData = async () => {
      if (__DEV__) console.log('[Strike] loadStrikeData START', Date.now());
      try {
          const balances = await getBalances();
          if (__DEV__) console.log('[Strike] getBalances DONE', Date.now());
          if (balances.data?.status === 401) {
              // signs out where Strike is offered; where it's hidden, the card stays with its notice
              expireStrikeSession(loc.cypherbox.home.strike_auth_expired);
          } else if (balances) {
              if (__DEV__) console.log('balances (post-login): ', balances);
              // Normalize: index 0 = BTC, index 1 = fiat (API order is not guaranteed)
              const btcBalance = balances?.find((b: any) => b.currency === 'BTC');
              const fiatBalance = balances?.find((b: any) => b.currency !== 'BTC');
              const normalizedBalances = [btcBalance || balances?.[0], fiatBalance || balances?.[1]];
              if (__DEV__) console.log('Normalized balances — BTC:', btcBalance, 'Fiat:', fiatBalance);
              setStrikeUser(normalizedBalances);
              if (__DEV__) console.log('Setting strikeBalance:', normalizedBalances?.[0]?.available * SATS);
              setStrikeBalance((normalizedBalances?.[0]?.available * SATS) || 0);
              const userCurrency = normalizedBalances?.[1]?.currency || 'USD';
              if (__DEV__) console.log('Strike currency from balances:', userCurrency);
              setStrikeCurrency(userCurrency); // Store user's currency in auth
              
              // Fetch rates from Strike API (not external sources)
              if (__DEV__) console.log('[Strike] fetching rates from Strike API START', Date.now());
              const strikeRates = await getStrikeRates();
              if (__DEV__) console.log('[Strike] getStrikeRates DONE', Date.now(), strikeRates);
              
              // Find the rate for user's currency (e.g., USD, EUR) - look at sourceCurrency for BTC rate
              // Strike API returns array directly, not wrapped in .data
              if (__DEV__) console.log('[Strike] looking for BTC ->', userCurrency);
              const ratesArray = strikeRates?.data || strikeRates;
              if (__DEV__) console.log('[Strike] ratesArray:', JSON.stringify(ratesArray));
              const currencyRate = ratesArray?.find((r: any) => r.sourceCurrency === 'BTC' && r.targetCurrency === userCurrency);
              if (__DEV__) console.log('[Strike] matched rate:', currencyRate);
              const numericAmount = currencyRate ? Number(currencyRate?.amount || 0) : 0;
              if (__DEV__) console.log('[Strike] rate for', userCurrency + ':', numericAmount);
              setMatchedRateStrike(numericAmount);
              
              try {
                  // Strike returns BTC amount (e.g., 0.00004814), not sats
                  // Just multiply directly by exchange rate to get USD
                  const availableBalance = Number(normalizedBalances?.[0]?.available || 0);
                  if (__DEV__) console.log('[Strike] availableBalance (BTC):', availableBalance, 'numericAmount:', numericAmount);
                  const rate = Number(availableBalance * (numericAmount || 0));
                  if (__DEV__) console.log('[Strike] strikeConverted (rate):', rate);
                  setStrikeConvertedBalance(rate);
              } catch (e) {
                  console.warn('Failed to calculate strike converted balance:', e);
                  const availableBalance = Number(normalizedBalances?.[0]?.available || 0);
                  const directRate = Number(availableBalance * (numericAmount || 0));
                  setStrikeConvertedBalance(directRate);
              }
          }
          // Activity log: best-effort poll of /invoices for newly-paid
          // Strike LN receives. Strike has no real-time hook, so this
          // only fires when something else triggers loadStrikeData
          // (HomeScreen focus / refresh). First-sync suppressed to
          // avoid backfilling existing receive history.
          try {
              await processStrikeInvoicesForActivity();
          } catch (diffErr) {
              if (__DEV__) console.warn('[Activity] strike invoice diff failed:', diffErr);
          }
      } catch (error) {
          console.error('Error loading Strike data:', error);
      }
  };

  // A third Strike login used to live here. It was unreachable (defined but
  // never wired to any control) and could not have worked anyway: it exchanged
  // the code in-app with an empty clientSecret against a confidential client.
  // The single working flow is CheckingAccountLogin, reached from this screen
  // via dispatchNavigate('CheckingAccountLogin').

  const tokenRefreshedRef = useRef(false);

  useEffect(() => {
    // None of this is for a signing phone, whose home is the signer: looking up the vaults' balances and uploading
    // their addresses for push notifications would show the servers which addresses are this vault's, and the rest
    // is the Lightning accounts' and rates, which the signer hides.
    if (signingMode) return;

    async function handleToken() {
      if (isAuth && token) {
        // Refresh token once on first load to avoid 401 race
        if (!tokenRefreshedRef.current) {
          tokenRefreshedRef.current = true;
          try {
            const newToken = await refreshCoinOSToken();
            if (newToken && newToken !== token) {
              const { setToken } = useAuthStore.getState();
              setToken(newToken);
              return; // token change will re-trigger this effect with fresh token
            }
          } catch (_) {}
        }
        handleUser();
        loadPayments();
      } else {
        // Not logged into Coinos - use BlueWallet's native rate for vaults
        try {
          const blueWalletRate = await getFiatRate('USD');
          setMatchedRate(blueWalletRate || 0);
          setMatchedRateBTC(blueWalletRate || 0);
        } catch (err) {
          if (__DEV__) console.log('BlueWallet rate error:', err);
        }
        setIsLoading(false)
      }
    }

    // async function getWithdrawal() {
    //   const wt = await AsyncStorage.getItem('withdrawThreshold');
    //   if(wt){
    //     setWt(Number(wt));
    //   }
    // }
    // getWithdrawal();
    // if(!walletID){
    //   setIsWalletLoaded(false)
    // }
    // if(!coldStorageWalletID){
    //   setIsColdWalletLoaded(false)
    // }
    // TEMPORARY: timing telemetry for the cold-load freeze. Bam reported a
    // 20–30s blank/spinner state on every reload + rebuild. These logs
    // attribute the wait time to specific awaits in the on-mount chain so
    // we know which one to optimize (Electrum fetchBalance, GroundControl
    // subscribe, CoinOS token refresh, etc.). Remove once the slow path
    // is identified and addressed.
    if (__DEV__) console.log('[HomeMount] effect fire', Date.now(), { isAuth: !!isAuth, hasToken: !!token, hasWallet: !!walletID, hasCold: !!coldStorageWalletID });
    // DIAGNOSTIC: dump the full BlueApp wallet list vs the saved vault
    // pointers, so an orphaned-vault report ("hot vault shows the Create card
    // but the wallet still exists") can be confirmed: is there an
    // HDsegwitBech32 wallet whose id does NOT equal walletID? Remove once the
    // adopt fix is verified in the field.
    if (__DEV__) {
      try {
        console.log(
          '[Wallets dump] count=', wallets?.length ?? 0,
          '| walletID=', walletID || '(none)',
          '| coldStorageWalletID=', coldStorageWalletID || '(none)',
        );
        (wallets || []).forEach((w: any, i: number) => {
          const safe = (fn: () => any) => { try { return fn(); } catch { return '?'; } };
          console.log(
            '[Wallets dump]  #' + i,
            'id=', safe(() => w.getID()),
            'type=', w?.type,
            'label=', safe(() => w.getLabel?.()),
            'hasSecret=', !!w?.secret,
            'balance=', safe(() => w.getBalance?.()),
          );
        });
      } catch (e) {
        console.log('[Wallets dump] failed:', e);
      }
    }
    const _t0 = Date.now();
    Promise.resolve(getWallet()).finally(() => __DEV__ && console.log('[HomeMount] getWallet done +', Date.now() - _t0, 'ms'));
    if (coldStorageWalletID) {
      Promise.resolve(getColdStorageWallet()).finally(() => __DEV__ && console.log('[HomeMount] getColdStorageWallet done +', Date.now() - _t0, 'ms'));
    } else {
      setIsColdWalletLoaded(false);
    }
    Promise.resolve(handleToken()).finally(() => __DEV__ && console.log('[HomeMount] handleToken done +', Date.now() - _t0, 'ms'));
  }, [signingMode, isAuth, token, wallets, walletID, coldStorageWalletID]);

  // CoinOS WebSocket for real-time payment notifications.
  //
  // Scoped to HomeScreen *focus*, not just mount: navigating away (Hot Vault
  // flow, Ark screens, Settings) tears the socket down so the WS reconnect
  // loop never runs during unrelated flows. Background push notifications
  // (registered in the effect below) still deliver payments while off-screen.
  useFocusEffect(
    useCallback(() => {
      if (!isAuth || !token) {
        disconnectCoinosSocket();
        setOnPaymentReceived(null);
        return;
      }
      if (__DEV__) console.log('[CoinOS WS] HomeScreen focused, connecting...');
      setCoinosUsername(user?.username || user);
      setOnPaymentReceived((data) => {
        if (__DEV__) console.log('[CoinOS WS] Payment callback, refreshing balance...');
        handleUser();
        loadPayments();
      });
      connectCoinosSocket();
      return () => {
        if (__DEV__) console.log('[CoinOS WS] HomeScreen unfocused, disconnecting');
        disconnectCoinosSocket();
        setOnPaymentReceived(null);
      };
    }, [isAuth, token, user])
  );

  // Push token registration is session-scoped, not screen-scoped: only re-run
  // when auth changes, so navigating between screens doesn't re-register.
  useEffect(() => {
    if (!isAuth || !token || !user) return;
    (async () => {
      try {
        const Notifications = require('../../../blue_modules/notifications').default;
        const pushTokenData = await Notifications.getPushToken();
        if (pushTokenData?.token) {
          registerPushToken(user?.username || user, pushTokenData.token);
        }
      } catch (error) {
        console.warn('[Push Token] Registration failed:', error);
      }
    })();
  }, [isAuth, token, user]);

  useEffect(() => {
    if (isAuth && token && ((!vaultAddress.startsWith('ln') && !vaultAddress.includes('@')) || (!coldStorageAddress.startsWith('ln') && !coldStorageAddress.includes('@'))) && !recommendedFee) {
      const init = async () => {
        const res = await bitcoinRecommendedFee();
        setRecommendedFee(res);
      }
      init();
    }
  }, [vaultAddress, coldStorageAddress])

  useEffect(() => {
    if(sendAddress && isAuth && token){
      if(startsWithLn(sendAddress)){
        handleLighteningInvoice()
      } else {
        dispatchNavigate('SendScreen', { currency, matchedRate, destination: normalizeSendDestination(sendAddress) });
      }
    }
  }, [sendAddress, isAuth, token])

  // useEffect(()  => {
  useFocusEffect(
    useCallback(() => {
      // Refresh CoinOS balance on focus
      if (isAuth && token) {
        handleUser();
      }
      if (strikeToken) {
        loadStrikeData();
      }
    }, [strikeToken])
  )

  // console.log('strikeToken: ', strikeToken)
  const successfullyAuthenticated = async () => {
    // const hasAcceptedTerms = await AsyncStorage.getItem('hasAcceptedTermsOfService')
    await startAndDecrypt()
    setWalletsInitialized(true);

    // if (await startAndDecrypt()) {
    //     setWalletsInitialized(true);
    //     if (hasAcceptedTerms === 'true') {
    //         dispatch(StackActions.replace(isHandset ? 'Navigation' : 'DrawerRoot'));
    //     } else {
    //         dispatch(StackActions.replace('GetStartedScreen'));
    //     }
    // }
    // else {
    //     dispatchNavigate('WelcomeScreen')
    // }
    // setIsLoading(false);
  };
  const handleLighteningInvoice = async () => {
    try {
      const response = await getInvoiceByLightening(sendAddress);
      const dollarAmount = (response.amount_msat / 1000) * matchedRate * btc(1);
      if(dollarAmount){
        dispatchNavigate('ReviewPayment', {
          value: response.amount_msat / 1000,
          converted: dollarAmount,
          isSats: true,
          to: sendAddress,
          fees: 0,
          type: 'lightening',
          description: response?.description,
          matchedRate: matchedRate,
          currency: currency,
          recommendedFee: recommendedFee || 0
        });
      } else {
        dispatchNavigate('SendScreen', { currency, matchedRate, destination: sendAddress.toLowerCase() });
      }
    } catch (error) {
        console.error('Error handleLighteningInvoice:', error);
        SimpleToast.show(loc.cypherbox.home.lightning_invoice_failed, SimpleToast.SHORT);
    }
}
  const obtainWalletAddress = async () => {
    let newAddress;
    try {
      if (!isElectrumDisabled && wallet) newAddress = await Promise.race([wallet?.getAddressAsync(), sleep(1000)]);
    } catch (_) { }
    if (newAddress === undefined && wallet) {
      // either sleep expired or getAddressAsync threw an exception
      console.warn('either sleep expired or getAddressAsync threw an exception');
      newAddress = wallet._getExternalAddressByIndex(wallet.getNextFreeAddressIndex());
    } else {
      saveToDisk(); // caching whatever getAddressAsync() generated internally
    }
    setVaultAddress(newAddress);
  }

  const obtainColdWalletAddress = async () => {
    let newAddress;
    try {
      if (!isElectrumDisabled && coldStorageWallet) newAddress = await Promise.race([coldStorageWallet?.getAddressAsync(), sleep(1000)]);
    } catch (_) { }
    if (newAddress === undefined && coldStorageWallet) {
      // either sleep expired or getAddressAsync threw an exception
      console.warn('either sleep expired or getAddressAsync threw an exception');
      newAddress = coldStorageWallet._getExternalAddressByIndex(coldStorageWallet.getNextFreeAddressIndex());
    } else {
      saveToDisk(); // caching whatever getAddressAsync() generated internally
    }
    setColdStorageAddress(newAddress);
  }

  useFocusEffect(
    useCallback(() => {
      setSendAddress(null)
      // not on a signing phone, whose home is the signer (see the wallet loading above)
      if (wallet && !signingMode) {
        obtainWalletAddress();
        (async () => {
          try {
            await Promise.race([wallet?.fetchUtxo(), sleep(10000)]);
          } catch (e) {
            if (__DEV__) console.log('coincontrol wallet.fetchUtxo() failed'); // either sleep expired or fetchUtxo threw an exception
          }
        })();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wallet, signingMode, sleep]),
  );

  useFocusEffect(
    useCallback(() => {
      if (coldStorageWallet && !signingMode) {
        obtainColdWalletAddress();
        (async () => {
          try {
            await Promise.race([coldStorageWallet?.fetchUtxo(), sleep(10000)]);
          } catch (e) {
            if (__DEV__) console.log('coincontrol coldStorageWallet.fetchUtxo() failed'); // either sleep expired or fetchUtxo threw an exception
          }
        })();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [coldStorageWallet, signingMode, sleep]),
  );

  const handleUser = async () => {
    // Ark-only users (no CoinOS auth) were hitting `getMe()` on every
    // pull-to-refresh and tripping the catch block → "Failed to load
    // balance" toast. The CoinOS-specific work (/user fetch, currency
    // rates, balance/user state) is now gated behind `isAuth && token`;
    // the BlueWallet fiat rate still runs for everyone because vault
    // screens and the Ark card depend on it.
    const coinosAuthed = !!(isAuth && token);
    let coinosCallFailed = false;
    try {
      // Single source of truth for CoinOS-side rate: BlueWallet's USD/BTC rate.
      // Stored as USD-per-BTC. Do not use the CoinOS rate API or Strike rate
      // here — both produced wrong-currency or zero values in past iterations.
      let finalRate = 0;
      try {
        finalRate = (await getFiatRate('USD')) || 0;
      } catch (rateErr) {
        if (__DEV__) console.log('BlueWallet rate error:', rateErr);
      }
      setMatchedRate(finalRate);
      setMatchedRateBTC(finalRate);
      if (__DEV__) console.log('[Coinos] matchedRate set to (USD/BTC):', finalRate);

      // CoinOS user/balance fetch is gated on auth so Ark-only users don't
      // hit a 401 and pollute the error log. The coinosCallFailed flag
      // distinguishes between "CoinOS-authed user lost their balance fetch"
      // (toast — they had something to load) and "Ark-only user, no balance
      // to fetch in the first place" (silent).
      let response: any = null;
      if (coinosAuthed) {
        try {
          response = await getMe();
        } catch (coinosErr) {
          console.error('CoinOS /user fetch failed:', coinosErr);
          coinosCallFailed = true;
        }
      }
      if (response) {
        // convertedRate is the USD value of the CoinOS balance. balance is in sats,
        // finalRate is USD-per-BTC, so multiply by btc(1) (= 1 / SATS) to get USD.
        setConvertedRate(finalRate * response.balance * btc(1));
        setCurrency("USD")
        setBalance(response?.balance ?? 0);
        setUser(response?.username);
      }

      if (coinosCallFailed) {
        SimpleToast.show(loc.cypherbox.home.coinos_balance_failed, SimpleToast.SHORT);
      }
    } catch (error) {
      console.error('handleUser unexpected error:', error);
      // No rate-refetch fallback — finalRate is already set in the try
      // block above (or 0 on its inner catch). Reaching this catch
      // means a non-rate error fired AFTER setMatchedRate*, so the
      // rate state is already valid. Toast is gated on coinosAuthed
      // so Ark-only users don't see a "Failed to load balance" alert
      // for a balance they don't have.
      if (coinosAuthed) {
        SimpleToast.show(loc.cypherbox.home.balance_failed, SimpleToast.SHORT);
      }
    } finally {
      setIsLoading(false)
      setRefreshing(false);
    }
  }

  const loadPayments = async (append = true) => {
    try {
      const paymentList = await getTransactionHistory(0, 5);
      setPayments(paymentList.payments);
    } catch (error) {
      console.error('Error loading payments:', error);
      SimpleToast.show(loc.cypherbox.home.payments_failed, SimpleToast.SHORT);
    }
  };

  const loginClickHandler = () => {
    // Custodian warning was previously a one-time gate on the way into
    // this flow (CheckingAccountIntro -> CheckingAccountLogin). It's now
    // an on-demand info screen reached via the "?" icon next to the
    // CUSTODIAL section header in CheckingAccountLogin, so we go straight
    // to the provider picker.
    dispatchNavigate('CheckingAccountLogin');
  };

  const onBarScanned = (value: any) => {
    if (!value) return;
    setSendAddress(value);
    // DeeplinkSchemaMatch.navigationRouteFor(
    //   { url: value },
    //   (completionValue) => {
    //     triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
    //     navigate(...completionValue);
    //   }
    // );
  };

  const onRefresh = async () => {
    setRefreshing(true);
    if (wallet) {
      await wallet?.fetchBalance();
    }
    if(coldStorageWallet){
      await coldStorageWallet?.fetchBalance();
    }
    handleUser();
    // Refresh Strike balance
    if (strikeToken) {
      try {
        const balances = await getBalances();
        if (balances && !balances.data?.status) {
          const btcBal = balances?.find((b: any) => b.currency === 'BTC');
          const fiatBal = balances?.find((b: any) => b.currency !== 'BTC');
          const normalized = [btcBal || balances?.[0], fiatBal || balances?.[1]];
          setStrikeUser(normalized);
          setStrikeBalance((normalized?.[0]?.available * SATS) || 0);
          const userCurrency = normalized?.[1]?.currency || 'USD';
          setStrikeCurrency(userCurrency); // Store user's currency in auth
        }
      } catch (e) {
        if (__DEV__) console.log('Error refreshing Strike balance:', e);
        SimpleToast.show(loc.cypherbox.home.strike_refresh_failed, SimpleToast.SHORT);
      }
    }
    // Pull-to-refresh also kicks an immediate Ark sync. Cheap (SQLite
    // reads + one esplora call) and in-flight-guarded so repeated pulls
    // don't stack.
    if (isArkAuth) {
      await arkSync.refresh();
    }
  };


  const createWallet = async () => {
    setIsLoading(true);

    let w: HDSegwitBech32Wallet;
    // btc was selected
    // index 2 radio - hd bip84
    w = new HDSegwitBech32Wallet();
    w.setLabel(label || loc.wallets.details_title);

    await w.generate();
    addWallet(w);
    await saveToDisk();
    A(A.ENUM.CREATED_WALLET);
    triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
    if (w.type === HDSegwitP2SHWallet.type || w.type === HDSegwitBech32Wallet.type) {
      // @ts-ignore: Return later to update
      dispatchNavigate('SavingVaultIntro', {
        walletID: w.getID(),
      });
    }
  };

  const exchangeRecentRate = async () => {
    const rates = await mostRecentFetchedRate();
    return rates
  }

  const exchangeRate = async (fiatUnit: FiatUnitType) => {
    const rates = await fetchedRate(fiatUnit);
    return rates
  }

  // const renderScene = ({ route }: { route: any }) => {
  //   switch (route.key) {
  //     case "hot":
  //       return <HotStorageTab />;
  //     case "cold":
  //       return <ColdStorageTab />;
  //     default:
  //       return null;
  //   }
  // };
  // const renderScene = SceneMap({
  //   hot: HotStorageTab,
  //   cold: ColdStorageTab,
  // });

  // No Lightning wallet of any kind (CoinOS, Strike or Bark). Home then draws
  // the "Unlock Lightning Wallet" card where the wallet carousel would be.
  const noLightningWallet = !isAuth && !isStrikeAuth && !isArkAuth;
  // ... unless the Hot Vault can hold USDT. The USDT card only lives in the
  // carousel, and the USDT account rides on the Hot Vault's seed, so a user
  // with vaults alone would otherwise hold dollars Home never shows. The
  // carousel then opens on the Lightning card's stand-in (WalletsView), with
  // the USDT card one swipe away. Same gate as the carousel's USDT slide;
  // useRegionGate above re-renders when a late region read moves it.
  const usdtWithoutLightning = noLightningWallet && isUsdtAvailable() && walletCanHoldUsdt(wallet);

  // Single contextual tip for the homepage, priority ordered. Drawn as a green
  // notice icon on the wallet card (components/HomeNotices); `situation` is
  // what brings it back after the user ignores it.
  const getHomeNotice = (): HomeNotice | null => {
    const coinosBalance = Number(balance) || 0;
    const strikeBal = Math.round(Number(strikeUser?.[0]?.available || 0) * SATS);
    const coinosTotal = Number(withdrawThreshold) + Number(reserveAmount);
    const strikeTotal = Number(withdrawStrikeThreshold) + Number(reserveStrikeAmount);
    // A rail that is not offered in this region (services/featureFlags)
    // cannot be withdrawn from here, so it does not raise the prompt.
    const coinosThresholdMet = isAuth && isCoinosAllowed() && coinosBalance >= coinosTotal;
    const strikeThresholdMet = isStrikeAuth && isStrikeAllowed() && strikeBal >= strikeTotal;
    const anyThresholdMet = coinosThresholdMet || strikeThresholdMet;
    const hasVault = !!(walletID || coldStorageWalletID);

    // Priority 1: Threshold met. Back after Ignore once a balance passes
    // another multiple of its threshold.
    if (anyThresholdMet) {
      const step = (bal: number, total: number) => (total > 0 ? Math.floor(bal / total) : 0);
      const situation = [
        coinosThresholdMet ? `coinos-${step(coinosBalance, coinosTotal)}` : '',
        strikeThresholdMet ? `strike-${step(strikeBal, strikeTotal)}` : '',
      ].join('|');
      return hasVault
        ? { id: 'threshold-withdraw', severity: 'green', icon: 'shield-checkmark-outline', situation, text: loc.cypherbox.home.threshold_met_withdraw }
        : { id: 'threshold-create-vault', severity: 'green', icon: 'add-circle-outline', situation, text: loc.cypherbox.home.threshold_met_create_vault };
    }

    // Priority 2: UTXO management
    const hotUtxos = wallet?.getUtxo?.() || [];
    const coldUtxos = coldStorageWallet?.getUtxo?.() || [];
    const allUtxos = [...hotUtxos, ...coldUtxos];
    const smallUtxos = allUtxos.filter((u: any) => u.value < 100000);
    const fee = recommendedFee?.halfHourFee || recommendedFee?.hourFee || 0;
    const feesAreLow = fee > 0 && fee <= 15;

    // Back after Ignore when the Hot Vault holds a different number of UTXOs.
    if (wallet && !coldStorageWallet && hotUtxos.length > 5) {
      return { id: 'utxo-upgrade-cold', severity: 'green', icon: 'snow-outline', situation: String(hotUtxos.length), text: loc.cypherbox.home.utxo_upgrade_cold };
    }

    // Back after Ignore on a later day with low fees.
    if (smallUtxos.length > 5 && feesAreLow) {
      return { id: 'utxo-consolidate', severity: 'green', icon: 'git-merge-outline', situation: daySituation(), text: loc.cypherbox.home.utxo_consolidate };
    }

    return null;
  };

  const homeNotice = getHomeNotice();

  // "Use this phone only for signing": the whole home becomes the signer. Checked after every hook above, so the
  // hook order stays the same either way.
  if (signingMode) return <SigningHome />;

  return (
    <ScreenLayout
      edges={Platform.OS === 'ios' ? HOME_IOS_EDGES : undefined}
      style={Platform.OS === 'ios' ? { paddingTop: iosTopGap } : undefined}
      RefreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor="white"
        />
      }
      disableScroll={false}>
        <View style={styles.container}>
          {isLoading ? (
            <ActivityIndicator size="large" color="#ffffff" />
          )
          :
          (
            <>
              {/* Top spacer, and the only lever that lifts the whole Total Assets
                  cluster on iPhone. The scroll viewport starts at y=48 and the header
                  row lands at y=48+50+0-34=64, so there are 16pt of headroom and no
                  more: past that the title and icons slide under the notch and clip.
                  Shrinking the spacer reflows the header, the Total Balance box, the
                  wallet cards and send/receive up together, so every per-combination
                  translateY below keeps its tuning exactly. translateY on those
                  wrappers cannot do this: it paints without reflowing, and the header
                  is already against the top of the viewport.
                  Ark-only is excluded because its header carries a -20 of its own and
                  already clips by 4pt as shipped, so lifting it further would bury it. */}
              <View style={{ height: Platform.OS === 'ios' && !(!isLoading && !isAuth && !isStrikeAuth && isArkAuth) ? 36 : 50 }} />
              {/*
                Header now hosts the "Scan with" picker — left-side scan
                icon → modal → camera → routes to the chosen wallet's send
                screen with the scanned destination pre-filled. The legacy
                `onBarScanned` prop is kept as a fallback for the default
                branch in handleWalletPicked.
              */}
              {/* Ark-only: lift the "Total Assets" header row (title + scan/
                  settings/activity icons) up a bit. translateY only moves it
                  visually (no reflow), so the balance box below stays put -- we
                  move the header, NOT the box. Other combos keep 0 (unchanged). */}
              <View style={{ transform: [{ translateY: (!isLoading && !isAuth && !isStrikeAuth && isArkAuth) ? -20 : 0 }] }}>
                <Header
                  onBarScanned={onBarScanned}
                  matchedRate={matchedRate}
                  matchedRateBTC={matchedRateBTC}
                  currency={currency}
                  wallet={wallet}
                  coldStorageWallet={coldStorageWallet}
                />
              </View>
              {/* All-three nudge: when CoinOS + Strike + Ark are all
                  connected, the BalanceView grows taller (extra
                  carousel content + ark-balance line). The catch-all
                  -53 below was authored for ≤2 wallets and over-pulls
                  the black box above the "Total Assets" header on iOS,
                  while also stretching the inner Strike fiat / rate
                  text down into the Withdraw/Top-up buttons because
                  the snap-carousel has to fit a 3-dot indicator row
                  underneath. The previous code had this case Android-
                  only with -18; iOS fell through to -53 and broke.
                  Single all-three branch now, platform-agnostic. */}
              {/* No-Strike combos (CoinOS alone / Ark alone / CoinOS+Ark)
                  shift Total Balance down 15pt vs the prior layout —
                  Bam's call (2026-05-10): the BalanceView felt cramped
                  against the header in those configurations. Strike-
                  included cases stay at their existing translateY
                  values — that layout was already tuned correctly. */}
              <Animated.View style={{ opacity: enterAnim, transform: [{ translateY: -31 /* lift Total Balance card 31pt up. Was -25, raised 6pt. The cards/send-receive base below moves the same 6pt, so the whole cluster rises together and the gap between the card and the wallet cards is unchanged. */ }, { translateY: (usdtWithoutLightning && !isLoading) ? 7 /* no LN wallet, USDT card: a two-page carousel like Strike alone, so the box takes that case's value; tuned on its own, the other cases keep theirs */ : (!isAuth && !isLoading && !isStrikeAuth && !isArkAuth) ? 8 /* no LN wallet: net stays -23, deliberately UNCHANGED by the 6pt lift in the base above (branch raised 2 -> 8 to cancel it). This layout is correct as-is and must not move. Original note: drop the Total Balance box + Unlock-Lightning card + send/receive so they stop overlapping the "Total Assets" header */ : (!isLoading && isStrikeAuth && isArkAuth && !isAuth) ? 7 /* Strike+Ark (no Coinos): balance box down 15pt vs prior -33 so the header doesn't crowd the Ark card on this combo */ : (!isLoading && isAuth && isStrikeAuth && isArkAuth) ? 7 : (!isLoading && isAuth && isStrikeAuth && !isArkAuth) ? 7 : (!isLoading && isStrikeAuth && !isAuth && !isArkAuth) ? 7 : (!isLoading && isAuth && !isStrikeAuth && !isArkAuth) ? -8 : (!isLoading && !isAuth && !isStrikeAuth && isArkAuth) ? -13 : (!isLoading && isAuth && !isStrikeAuth && isArkAuth) ? 7 /* Coinos+Ark: balance box down a touch toward the card, but keep clear space above the cards (tighten the 2-box cluster modestly) */ : -53 }, { translateY: enterTranslate }] }}>
                <BalanceView
                  // balance={`${(btc(1) * (Number(balance) || 0)) + (Number(ColdStorageBalanceVault?.split(' ')[0]) || 0) + (Number(balanceVault?.split(' ')[0]) || 0)} BTC`}
                  // Ark balance is stored in zustand as plain sats (see
                  // setArkBalance in useArkSync). Multiply by btc(1) (=1e-8)
                  // to fold it into the BTC total, and by matchedRate (USD
                  // per sat) for the fiat total. Gated on isArkAuth so an
                  // orphaned `arkBalance` state from a previous wallet
                  // doesn't pollute the headline before the boot-restore
                  // hook clears it.
                  balance={`${((btc(1) * (Number(balance) || 0)) + (isStrikeAuth ? Number(strikeUser?.[0]?.available || 0) : 0) + (Number(ColdStorageBalanceVault?.split(' ')[0]) || 0) + (Number(balanceVault?.split(' ')[0]) || 0) + (isArkAuth ? (Number(arkBalance) || 0) * btc(1) : 0)).toFixed(8)} ${btcUnit()}`}
                  convertedRate={`$${((isStrikeAuth ? (strikeConvertedBalance || 0) : 0) + Number(convertedRate || 0) + ((Number(coldStorageBalanceWithoutSuffix || 0) * Number(matchedRateBTC || 0)) + (Number(balanceWithoutSuffix || 0) * Number(matchedRateBTC || 0))) + (isArkAuth ? (Number(arkBalance) || 0) * Number(matchedRate || 0) * btc(1) : 0)).toFixed(2)}`}
                  // Show "+ Add Account" until the user has all three
                  // distinct rails connected. The previous `length < 2`
                  // gate hid the button as soon as any two were added,
                  // which meant a user who connected CoinOS + Ark
                  // couldn't reach the Lightning-account menu to add
                  // Strike. We gate per-rail instead of by raw count
                  // because the same wallet shouldn't be addable twice.
                  showAddAccount={(!isAuth || !isStrikeAuth || !isArkAuth) && !isLoading}
                  // Custodian warning is no longer a creation step — see
                  // loginClickHandler comment above. Go straight to the
                  // provider picker on every add-account tap.
                  onAddAccount={() => dispatchNavigate('CheckingAccountLogin')}
                  carouselPage={carouselPage}
                  carouselTotal={carouselTotal}
                  carouselKinds={carouselKinds}
                  onDotPress={(i) => walletsViewRef.current?.snapTo(i)}
                />
              </Animated.View>
            </>
          )}

          {/* */}

                    {/* Add Account button moved into BalanceView */}
          {/* Lightning Accounts title moved into WalletsView carousel */}

          {/* No-Strike combos shift the wallet-cards row down 10pt vs
              the prior layout — paired with the BalanceView shift above
              so the gap between them stays the same. Strike-included
              cases stay at their existing translateY values. */}
          <Animated.View style={{ opacity: enterAnim, transform: [{ translateY: -30 /* lift wallet cards + circular view + send/receive group 30pt up. Raised 6pt to match the Total Assets card base above, so the cluster moves as one and the card-to-wallets gap tuned earlier is preserved. Previously -24, itself relaxed by 6pt so every Lightning-wallet combination sits clear of the Total Assets card instead of touching it. Changing the BASE keeps all per-combination tuning below intact and shifts them equally. */ }, { translateY: (usdtWithoutLightning && !isLoading) ? homeLift(-8, 12) /* no LN wallet, USDT card: the carousel holds the Unlock-Lightning card and the USDT card, a two-page carousel like Strike alone. Measured on the iPhone 17 Pro sim at that case's -3: the card sat 17pt under the Total Balance box, 5pt more than the ~12 tuned for the Lightning combos, so 5pt up. Android gets the same 5pt on top of that case's value, unmeasured. Tuned on its own, the other cases keep theirs */ : (!isAuth && !isLoading && !isStrikeAuth && !isArkAuth) ? 2 /* no LN wallet: net stays -28, deliberately unaffected by the base changes above (branch moved -4 -> 2 to cancel the 6pt lift). This layout is correct as-is and must not move. This case renders the Unlock-Lightning CTA rather than a wallet card, and it was already spaced correctly. */ : (!isLoading && isArkAuth && !isStrikeAuth && !isAuth) ? -20 : (!isLoading && isAuth && !isStrikeAuth && !isArkAuth) ? homeLift(-26, -13) /* CoinOS alone: measured 25pt under the Total Balance box (box ends 274, card at 299). This is the only single-page carousel, no fiat card means no indicator row, so it reflows unlike every other combo and a shared constant does not transfer. -26 brings it to ~12. */ : (!isLoading && isAuth && isStrikeAuth && isArkAuth) ? homeLift(-13, 0) /* all-three: both carousel pages sat ~25-28pt below the Total Balance box. Lift the cluster 13pt so the Ark card and the Strike/Coinos circular pair both close up to it. The shared Receive/Send row rides along and this combo's BUTTONS_TOP above puts the space back underneath. */ : (!isLoading && isStrikeAuth && isArkAuth) ? homeLift(-8, -5) /* Strike+Ark: 7pt up, to close the gap between the Total Balance box and the wallet card. The Receive/Send row rides along, and this combo's BUTTONS_TOP above adds the space back below the card. */ : (!isLoading && isStrikeAuth && !isAuth && !isArkAuth) ? homeLift(-3, 17) /* Strike alone: was 17, which left the card 32pt under the Total Balance box (box ends 272, card at 304). -3 brings it to ~12, the gap approved for Strike+Ark. Not the same number as that combo (-8) because this one is a two-page carousel where that one is three, which is worth ~5pt of reflow. */ : (!isLoading && isAuth && isStrikeAuth && !isArkAuth) ? homeLift(-13, 12) /* CoinOS+Strike, no Ark: the circular pair sat 41pt under the Total Balance box (box ends 267, circles start 308). Lift 25pt to bring it to ~16. The Receive/Send pair lives inside CircularView here, not the shared row, so it rides along and the spacing under the circles is unchanged. */ : (!isLoading && isAuth && !isStrikeAuth && isArkAuth) ? -1 : -68 }, { translateY: enterTranslate }] }}>
            {/*
              Carousel-vs-CTA gate. Falls through to CreateLightningAccount only
              when NO Lightning provider (CoinOS / Strike / Ark) is connected
              and there is no USDT card to show; with one, WalletsView carries
              the same card as its first slide (usdtWithoutLightning above).
              Adding isArkAuth here is what makes a freshly-created Ark wallet
              actually appear in the carousel — without it, an Ark-only user
              still sees the "Create Lightning Account" CTA on Home.
              translateY is -80 for Ark-only (vs -58 for custodial wallets)
              because the BalanceView's showAddAccount button (~40pt) adds more
              top-weight to the black box than the page-indicator rows (~17pt)
              that show when multiple wallet tabs exist, causing snap-carousel
              to measure a slightly different Y for the active item. The extra
              22pt compensates for that centroid shift.
            */}
            {noLightningWallet && !isLoading && !usdtWithoutLightning ? (
              <>
                <CreateLightningAccount onPress={loginClickHandler} />
                {(hasSavingVault || hasColdStorage) && (
                  <VaultReceiveSendRow
                    onReceive={() => { setReceiveType(true); refRBSheet.current.open(); }}
                    onSend={() => { refSendRBSheet.current.open(); }}
                  />
                )}
              </>
            ) : !isLoading && (
              <WalletsView
                ref={walletsViewRef}
                balance={balance}
                convertedRate={convertedRate}
                currency={currency}
                isLoading={isLoading}
                matchedRate={matchedRate}
                refRBSheet={refRBSheet}
                refSendRBSheet={refSendRBSheet}
                refSwapRBSheet={refSwapRBSheet}
                setReceiveType={setReceiveType}
                strikeBalance={strikeBalance}
                wallet={wallet}
                coldStorageWallet={coldStorageWallet}
                matchedRateStrike={Number(matchedRateStrike || 0)}
                strikeConvertedBalance={Number(strikeConvertedBalance || 0)}
                currencyStrike={strikeUser?.[1]?.currency || 'USD'}
                homeNotice={homeNotice}
                onPageChange={(index, total, kinds) => {
                  setCarouselPage(index);
                  setCarouselTotal(total);
                  setCarouselKinds(kinds);
                }}
                onCreateLightning={loginClickHandler}
              />
            )}
          </Animated.View>

          {/* */}

          {/* Android-only nudge (+20pt): the vaults + withdraw/top-up
              section sits 20pt too high on Android vs iOS. iOS layout
              is correct — only Android needs the bump. Applied to both
              the loading-spinner placeholder and the BottomBar so they
              stay aligned across the loading transition. */}
          {!isLoading && (isWalletLoaded || isColdWalletLoaded) &&
            <Animated.View style={{height: 205, marginTop: 5, marginBottom: 0, justifyContent: 'center', alignItems: 'center', opacity: enterAnim, transform: [{ translateY: ((isAuth || isStrikeAuth || isArkAuth) ? -30 : usdtWithoutLightning ? -30 /* no LN wallet, USDT card: the carousel above is as tall as with a Lightning wallet, so the vault block keeps that distance */ : -70) + (Platform.OS === 'android' ? 20 : 0) }, { translateY: enterTranslate }]}}>
              <ActivityIndicator size="small" color="#23C47F" />
            </Animated.View>
          }
          {!isLoading && !isWalletLoaded && !isColdWalletLoaded &&
            <Animated.View style={{height: 205, marginBottom: 20, opacity: enterAnim, transform: [{ translateY: ((isAuth || isStrikeAuth || isArkAuth) ? -30 : usdtWithoutLightning ? -30 /* no LN wallet, USDT card: the carousel above is as tall as with a Lightning wallet, so the vault block keeps that distance */ : -70) + (Platform.OS === 'android' ? 20 : 0) }, { translateY: enterTranslate }]}}>
              <BottomBar
                balance={balance}
                balanceVault={balanceVault}
                refWithdrawRBSheet={refWithdrawRBSheet}
                balanceWithoutSuffix={balanceWithoutSuffix}
                coldStorageAddress={coldStorageAddress}
                coldStorageBalanceVault={ColdStorageBalanceVault}
                coldStorageBalanceWithoutSuffix={coldStorageBalanceWithoutSuffix}
                coldStorageWallet={coldStorageWallet}
                currency={currency}
                currencyStrike={strikeUser?.[1]?.currency || 'USD'}
                matchedRateStrike={Number(matchedRateStrike || 0)}
                strikeConvertedBalance={Number(strikeConvertedBalance || 0)}
                hasColdStorage={hasColdStorage}
                hasSavingVault={hasSavingVault}
                matchedRate={matchedRate}
                matchedRateBTC={matchedRateBTC}
                recommendedFee={recommendedFee}
                vaultAddress={vaultAddress}
                wallet={wallet}
                refTopupRBSheet={refTopupRBSheet}
              />
            </Animated.View>
          }
        </View>
      <RBSheet
        ref={refRBSheet}
        height={heights / 2 + 20}
        openDuration={350}
        closeDuration={250}
        draggable
        dragOnContent
        closeOnPressBack
        customStyles={{
          wrapper: {
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          draggableIcon: {
            backgroundColor: '#555',
            width: 40,
          },
          container: {
            backgroundColor: 'transparent',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
          }
        }}
        customModalProps={{
          animationType: 'fade',
          statusBarTranslucent: true,
        }}
        customAvoidingViewProps={{
          enabled: false,
        }}
      >
        {/* <ReceivedList refRBSheet={refRBSheet} receiveType={receiveType} matchedRate={matchedRate} currency={currency} /> */}
        <ReceivedListNew
          setReceivedListSecondTab={setReceivedListSecondTab}
          refRBSheet={refRBSheet}
          receiveType={receiveType}
          // Rate fallback chain: prefer Strike's rate (drives the EUR
          // display for EUR Strike accounts), but fall back to the
          // BlueWallet-derived `matchedRate` when Strike isn't logged
          // in. Previous version was hard-wired to `matchedRateStrike`,
          // which is 0 until the Strike rate fetch runs — so the
          // CoinOS Lightning invoice keyboard displayed "$0.00" for
          // any sat amount when Strike was logged out.
          matchedRate={matchedRateStrike || matchedRate}
          currency={strikeUser?.[1]?.currency || 'USD'}
          wallet={wallet}
          coldStorageWallet={coldStorageWallet}
          vaultAddress={vaultAddress}
          coldStorageAddress={coldStorageAddress}
          initialVaultType={initialVaultType}
        />
      </RBSheet>

      <RBSheet
        ref={refSendRBSheet}
        height={heights / 2 + 20}
        openDuration={350}
        closeDuration={250}
        draggable
        dragOnContent
        closeOnPressBack
        customStyles={{
          wrapper: {
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          draggableIcon: {
            backgroundColor: '#555',
            width: 40,
          },
          container: {
            backgroundColor: 'transparent',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
          }
        }}
        customModalProps={{
          animationType: 'fade',
          statusBarTranslucent: true,
        }}
        customAvoidingViewProps={{
          enabled: false,
        }}
      >
        <SendListNew refRBSheet={refSendRBSheet} reopenSendSheet={reopenSendSheet} receiveType={receiveType} matchedRate={matchedRateBTC} matchedRateBTC={matchedRateBTC} currency="USD" wallet={wallet} coldStorageWallet={coldStorageWallet} />
      </RBSheet>

      <RBSheet
        ref={refWithdrawRBSheet}
        height={heights / 2 + 20}
        openDuration={350}
        closeDuration={250}
        draggable
        dragOnContent
        closeOnPressBack
        customStyles={{
          wrapper: {
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          draggableIcon: {
            backgroundColor: '#555',
            width: 40,
          },
          container: {
            backgroundColor: 'transparent',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
          }
        }}
        customModalProps={{
          animationType: 'fade',
          statusBarTranslucent: true,
        }}
        customAvoidingViewProps={{
          enabled: false,
        }}
      >
        <WithdrawList 
          balance={balance}
          refRBSheet={refWithdrawRBSheet} 
          receiveType={receiveType} 
          matchedRate={matchedRate} 
          currency={currency} 
          wallet={wallet} 
          currencyStrike={strikeUser?.[1]?.currency || 'USD'}
          matchedRateStrike={Number(matchedRateStrike || 0)}
                strikeConvertedBalance={Number(strikeConvertedBalance || 0)}
          recommendedFee={recommendedFee}
          coldStorageAddress={coldStorageAddress}
          vaultAddress={vaultAddress}
          coldStorageWallet={coldStorageWallet} 
        />
      </RBSheet>

      <RBSheet
        ref={refTopupRBSheet}
        height={heights / 2 + 20}
        openDuration={350}
        closeDuration={250}
        draggable
        dragOnContent
        closeOnPressBack
        customStyles={{
          wrapper: {
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          draggableIcon: {
            backgroundColor: '#555',
            width: 40,
          },
          container: {
            backgroundColor: 'transparent',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
          }
        }}
        customModalProps={{
          animationType: 'fade',
          statusBarTranslucent: true,
        }}
        customAvoidingViewProps={{
          enabled: false,
        }}
      >
        <TopupList
          refRBSheet={refTopupRBSheet}
          matchedRateBTC={matchedRateBTC}
          currency={strikeUser?.[1]?.currency || 'USD'}
          wallet={wallet}
          coldStorageWallet={coldStorageWallet}
        />
      </RBSheet>

      <RBSheet
        ref={refSwapRBSheet}
        height={420}
        openDuration={350}
        closeDuration={250}
        draggable
        dragOnContent
        closeOnPressBack
        customStyles={{
          wrapper: {
            backgroundColor: 'rgba(0,0,0,0.5)',
          },
          draggableIcon: {
            backgroundColor: '#555',
            width: 40,
          },
          container: {
            backgroundColor: 'transparent',
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
          }
        }}
        customModalProps={{
          animationType: 'fade',
          statusBarTranslucent: true,
        }}
        customAvoidingViewProps={{
          enabled: false,
        }}
      >
        <SwapSheet
          refSwapRBSheet={refSwapRBSheet}
          user={user}
          strikeMe={strikeMe}
          // Per-rail balances (sats) — keyed by lightningSwap provider id.
          // SwapSheet forwards the source-rail's value as `sourceBalance`
          // to SwapAmount so the keyboard's max-button works regardless
          // of which provider is selected. Reads `arkBalance` directly
          // from zustand via getState() since it's not a HomeScreen
          // useState-owned value like coinos/strike are.
          balanceByProvider={{
            coinos: Number(balance) || 0,
            strike: Number(strikeBalance) || 0,
            ark: Number(useAuthStore.getState().arkBalance || 0),
          }}
        />
      </RBSheet>
      
    </ScreenLayout>
  );
}