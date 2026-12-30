import {
  isNetworkShapedFailure,
  markWithdrawIndeterminate,
} from '@Cypher/services/coinos/withdrawGuard';
import { readCoinosJson } from '@Cypher/services/coinos/apiResponse';
import useAuthStore from '@Cypher/stores/authStore';
import { expireCoinosSession } from '../services/sessionExpiry';
import { CoinosRequestError } from '@Cypher/services/coinos/apiResponse';
import { readCoinosJsonText, refusalLeavesOutcomeUnknown } from '@Cypher/services/coinos/withdrawRefusal';
import {
  isGatewayStatus,
  lightningSendAnswerLeavesOutcomeUnknown,
  lightningSendErrorLeavesOutcomeUnknown,
  markLightningSendNotConfirmed,
} from '@Cypher/services/coinos/lightningSendGuard';
import SimpleToast from "react-native-simple-toast";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { updateExchangeRate, EXCHANGE_RATES_STORAGE_KEY } from "../../blue_modules/currency";
import { getFiatRate } from "../../models/fiatUnit";
import { assertLnurlPayCallbackUrl, assertAmountWithinSendable, buildCallbackUrl, verifyLnurlPayInvoice } from "./lnurlPayValidation";
import loc from "../../loc";

const BASE_URL = 'https://coinos.io/api';

const withAuthToken = async (requestConfig: any) => {
  const authToken = useAuthStore.getState().token;
  if (!authToken) {
    throw new Error('Authentication required. Please login to continue.');
  }
  return {
    ...requestConfig,
    headers: {
      ...requestConfig.headers,
      Authorization: `${authToken}`,
    },
  };
};

export const registerUser = async (username: string, password: string) => {
  try {
    const payload = {
        user: {
            username: username,
            password: password,
        }
    }
if (__DEV__) console.log('payload:', payload)
    const response = await fetch(`${BASE_URL}/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    return await response.text();
  } catch (error) {
    console.error('Error registering user:', error);
    throw error;
  }
};

export const loginUser = async (username: string, password: string, recaptchaToken: string) => {
  try {
    const payload = {
        username,
        password,
        recaptcha: recaptchaToken || '' // Send empty string if no token
    };
    
if (__DEV__) console.log('Logging in with username:', username);
    
    const response = await fetch(`${BASE_URL}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'CoinOS-Mobile-App',
      },
      body: JSON.stringify(payload),
    });
    
if (__DEV__) console.log('Response status:', response.status);
    
    if (response.status === 401) {
      const errorText = await response.text();
      // Diagnostic — multiple users have reported "Captcha verification
      // failed" on CoinOS login but our prior throw discarded the raw
      // response. Log the literal body + response headers so we can tell
      // apart: "failed captcha" (Google scored low / domain mismatch /
      // action mismatch), "invalid recaptcha" (siteKey wrong), or anything
      // else CoinOS might surface. Trim/limit so we don't dump huge bodies.
      console.log(
        '[CoinOS login 401]',
        'bodyLen=', errorText?.length ?? 0,
        'bodyHead=', JSON.stringify(errorText?.slice?.(0, 300) ?? ''),
        'contentType=', response.headers.get('content-type'),
        'recaptchaTokenLen=', recaptchaToken?.length ?? 0,
      );
      if (errorText === 'failed captcha' || errorText.includes('captcha')) {
        throw new Error('Captcha verification failed. Please try again.');
      }
      if (errorText === '2fa required' || errorText.includes('2fa')) {
        throw new Error('2fa required');
      }
      throw new Error(loc.cypherbox.services.coinos_api.invalid_credentials);
    }
    
    if (response.status === 429) {
      throw new Error(loc.cypherbox.services.coinos_api.too_many_attempts);
    }

    // 502/503/504 are transient gateway errors from CoinOS's own
    // infrastructure (Cloudflare briefly can't reach their origin), not a
    // credential problem. Give the user a retry hint instead of a raw
    // "status 502". Observed intermittently 2026-07-08.
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new Error(loc.cypherbox.services.coinos_api.temporarily_unavailable);
    }

    if (!response.ok) {
      throw new Error(String(loc.formatString(loc.cypherbox.services.coinos_api.login_failed_status, { status: response.status })));
    }
    
    return await response.json();
  } catch (error) {
    console.error('Error logging in user:', error);
    throw error;
  }
};

/**
 * Silently refresh CoinOS token using stored Keychain credentials.
 * Returns the new token string on success, or null if refresh fails.
 * Does NOT require captcha — CoinOS allows re-login without it for existing sessions.
 *
 * De-duped across the JS bundle lifetime: reading the biometric-protected
 * keychain entry always shows a FaceID/TouchID prompt, so only do it once
 * per app launch regardless of how many times HomeScreen mounts.
 */
let _coinosTokenRefreshAttempted = false;
export const resetCoinOSTokenRefresh = () => {
  _coinosTokenRefreshAttempted = false;
};
export const refreshCoinOSToken = async (): Promise<string | null> => {
  if (_coinosTokenRefreshAttempted) return null;
  _coinosTokenRefreshAttempted = true;
  try {
    const Keychain = require('react-native-keychain');
    const credentials = await Keychain.getGenericPassword({
      service: 'coinos-login',
      authenticationPrompt: { title: loc.cypherbox.services.coinos_api.auth_prompt_refresh_session },
    });

    if (!credentials || !credentials.username || !credentials.password) {
if (__DEV__) console.log('[CoinOS] No keychain credentials for token refresh');
      return null;
    }

    const payload = {
      username: credentials.username,
      password: credentials.password,
      recaptcha: '',
    };

    const response = await fetch(`${BASE_URL}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'CoinOS-Mobile-App',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      // Diagnostic — when silent token refresh started 401-ing for multiple
      // users (and persisted across networks), the comment above said
      // CoinOS "allows re-login without captcha for existing sessions."
      // That's worth verifying — if CoinOS now requires captcha on EVERY
      // login including silent refresh, this whole path is broken and we
      // need to either drive the captcha here too or stop calling refresh
      // and force a manual login. The body tells us which.
      const errorText = await response.text().catch(() => '');
      console.warn(
        '[CoinOS] Token refresh failed:',
        response.status,
        'bodyHead=', JSON.stringify(errorText?.slice?.(0, 300) ?? ''),
        'contentType=', response.headers.get('content-type'),
      );
      return null;
    }

    const data = await response.json();
    if (data?.token) {
if (__DEV__) console.log('[CoinOS] Token refreshed successfully');
      return data.token;
    }
    return null;
  } catch (e: any) {
    console.warn('[CoinOS] Token refresh error:', e.message);
    return null;
  }
};

export const forgetPassword = async (email: string) => {
  try {
    const response = await fetch(`${BASE_URL}/forgot`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({email}),
    });

    return await response.text();
  } catch (error) {
    console.error('Error registering user:', error);
    throw error;
  }
};

export const updateUserName = async (id: string, email: string) => {
  try {
    const response = await fetch(`${BASE_URL}/request`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id, email }),
    }));
    return await response.text();
  } catch (error) {
    console.error('Error sending bitcoin payment:', error);
    throw error;
  }
};

export const createInvoice = async (invoiceData: any) => {
  try {
    const response = await fetch(`${BASE_URL}/invoice`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ invoice: invoiceData }),
    }));
    // CoinOS answers a failed create as HTTP 500 with the reason as a plain
    // text body (an address type its node cannot serve, for one), so read the
    // status before parsing: parsing that body as JSON threw a SyntaxError and
    // the screens showed a generic "try again" with the reason lost. A 401
    // expires the session, as the other authenticated calls do.
    return await readCoinosJson(response, () => expireCoinosSession());
  } catch (error) {
    console.error('Error creating invoice:', error);
    throw error;
  }
};

export const getInvoiceByLightening = async (hash: string) => {
  try {
    const response = await fetch(`${BASE_URL}/decode/${hash}`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));
    return await response.json();
  } catch (error) {
    console.error('Error fetching invoice by lightening coinos:', error);
    throw error;
  }
};

export const getInvoiceByHash = async (hash: string) => {
  try {
    const response = await fetch(`${BASE_URL}/invoice/${hash}`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));
    return await response.json();
  } catch (error) {
    console.error('Error fetching invoice by hash:', error);
    throw error;
  }
};

export const sendLightningPayment = async (payreq: string, memo: string, amount?: any) => {
  // Bound the HTTP call so a stuck backend / Cloudflare 524 can't hang the
  // caller's UI indefinitely. The Coinos LN payment may still complete on
  // their side after we abort; the caller must treat AbortError as PENDING
  // (do not invite a retry — see 2026-05-31 incident notes).
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45_000);
  try {
if (__DEV__) console.log('sendLightningPayment payload: ', amount, amount && amount !== '' && amount !== 0 ? { payreq: payreq, memo: memo, amount } : { payreq: payreq, memo: memo })
    const response = await fetch(`${BASE_URL}/payments`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(amount && amount !== '' && amount !== 0 ? { payreq: payreq, memo: memo, amount } : { payreq: payreq, memo: memo }),
      signal: controller.signal,
    }));

if (__DEV__) console.log('response: ', response)
    const responseJSON = await response.text();
if (__DEV__) console.log('responseJSON: ', responseJSON)
    return responseJSON;
  } catch (error) {
    console.error('Error sending lightning payment:', error);
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

export const sendCoinsViaUsername = async (address: string, amount: number, memo: string) => {
  try {
    let [name, domain] = address.split("@");
    const user = useAuthStore.getState().user;

    if(user?.toLowerCase() === name?.toLowerCase()){
      SimpleToast.show(loc.cypherbox.services.coinos_api.cannot_send_to_self, SimpleToast.SHORT);
      throw new Error(loc.cypherbox.services.coinos_api.cannot_send_to_self);
    }

    let url = `https://${domain}/.well-known/lnurlp/${name}`;

    const response = await fetch(url);
if (__DEV__) console.log('sendCoinsViaLNURL response: ', response)
    const lnurlPayData = await response.json();
if (__DEV__) console.log('sendCoinsViaLNURL lnurlPayData: ', lnurlPayData)

    if (lnurlPayData.tag === "payRequest") {
      // Verify the service before trusting anything it returns: https-only
      // callback, declared min/max bounds, then verify the returned invoice
      // matches the amount the user confirmed and commits to the service
      // metadata (same checks as the hardened class/lnurl.js path).
      assertLnurlPayCallbackUrl(lnurlPayData.callback);
      const amountMsat = Math.floor(amount * 1000);
      assertAmountWithinSendable(amountMsat, lnurlPayData.minSendable, lnurlPayData.maxSendable);
      const paymentResponse = await fetch(buildCallbackUrl(lnurlPayData.callback, amountMsat), {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
        },
      });
if (__DEV__) console.log('sendCoinsViaLNURL paymentResponse: ', paymentResponse)

      const paymentResult = await paymentResponse.json();
if (__DEV__) console.log('sendCoinsViaLNURL paymentResult: ', paymentResult)
      if(paymentResult.pr){
        verifyLnurlPayInvoice(paymentResult.pr, amount, lnurlPayData.metadata);
if (__DEV__) console.log('domain: ', domain)
        if(domain == 'coinos.io'){
          // From here on the payment request is out, or on its way out. A lost
          // connection, or an answer from a gateway in front of CoinOS, leaves
          // the payment's fate unknown. It is flagged for the screen instead of
          // being reported as a failure (services/coinos/lightningSendGuard).
          let response;
          try {
            response = await fetch(`${BASE_URL}/payments`, await withAuthToken({
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ amount: amount, hash: paymentResult.pr }),
            }));
          } catch (error) {
            if (lightningSendErrorLeavesOutcomeUnknown(error)) throw markLightningSendNotConfirmed();
            throw error;
          }
          if (isGatewayStatus(response.status)) throw markLightningSendNotConfirmed();

if (__DEV__) console.log('response: ', response)
          const responseJSON = await response.json();
if (__DEV__) console.log('responseJSON: ', responseJSON)
          return responseJSON;
        } else {
          let sendToUser;
          try {
            sendToUser = await sendLightningPayment(paymentResult.pr, memo, amount)
          } catch (error) {
            // The 45 second limit, or the connection failed at the payment step.
            // CoinOS may still complete the payment, and the next try would ask
            // the recipient for a new invoice.
            if (lightningSendErrorLeavesOutcomeUnknown(error)) throw markLightningSendNotConfirmed();
            throw error;
          }
          if (lightningSendAnswerLeavesOutcomeUnknown(sendToUser)) throw markLightningSendNotConfirmed();

if (__DEV__) console.log('sendToUser: ' ,sendToUser)
          return sendToUser;

        }
      } else {
        SimpleToast.show(paymentResult.reason, SimpleToast.SHORT);
        throw paymentResult?.reason;
      }
    } else {
      SimpleToast.show(loc.cypherbox.services.coinos_api.invalid_lnurl_pay_response, SimpleToast.SHORT)
      throw new Error("Invalid LNURL-pay response");
    }
  } catch (error) {
    console.error("Error sending LNURL-pay payment:", error);
    throw error;
  }
}

export const sendInternalPayment = async (amount: number, hash: string) => {
  try {
    const response = await fetch(`${BASE_URL}/payments`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amount, hash }),
    }));
    return await response.json();
  } catch (error) {
    console.error('Error sending internal payment:', error);
    throw error;
  }
};

// Static mainnet fee tiers (sat/vB), used only when BOTH live sources are
// unreachable. Conservative-but-usable so an on-chain withdraw is never
// hard-blocked by a fee-endpoint outage. Same keys mempool.space returns.
export const FALLBACK_FEE_TIERS = {
  fastestFee: 20,
  halfHourFee: 12,
  hourFee: 8,
  economyFee: 4,
  minimumFee: 1,
};

// On-chain fee tiers for the withdraw/send fee selector. mempool.space is the
// primary source, but it intermittently rate-limits / Cloudflare-bot-blocks the
// mobile client (per-platform, so it can fail on Android while iOS is fine). The
// old version threw on any failure, leaving `recommendedFee` undefined — which
// UNMOUNTED the whole fee selector in ReviewPayment and dead-ended the withdraw.
// Now fall back to the blockstream esplora we already use, then to static tiers,
// so the selector always has usable values and the flow never gets stuck.
/**
 * How long a single fee-source lookup may take before we move on.
 *
 * This is the load-bearing part of the fallback chain, not a nicety. Neither
 * fetch below used to carry a timeout, and React Native's default is around 60s
 * per request, so a source that HANGS rather than errors never yields. Observed
 * on device 2026-08-25: mempool.space timed out, execution moved to blockstream,
 * blockstream hung, and the static-tier return below was therefore unreachable.
 * `recommendedFee` stayed at its initial empty value indefinitely and the fee
 * selector rendered an empty list, which reads as a dead button.
 *
 * A three-tier fallback that can only ever reach tier one is not a fallback.
 * 4s matches fetchExitFeeRates in services/ark/exitFunding.ts.
 */
const FEE_SOURCE_TIMEOUT_MS = 4000;

const fetchWithTimeout = async (url: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEE_SOURCE_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

export const bitcoinRecommendedFee = async () => {
  // Primary: mempool.space (native shape).
  try {
    const response = await fetchWithTimeout(`https://mempool.space/api/v1/fees/recommended`);
    if (response.ok) {
      const data = await response.json();
      if (data?.fastestFee != null) return data;
    }
  } catch (error) {
    console.warn('bitcoinRecommendedFee: mempool.space failed, trying blockstream:', error);
  }

  // Fallback 1: blockstream fee-estimates — a map of confirmation-target (in
  // blocks) to sat/vB. Already a trusted endpoint (the Ark esplora). Map its
  // targets onto mempool's tier shape so the UI is unchanged.
  try {
    const response = await fetchWithTimeout(`https://blockstream.info/api/fee-estimates`);
    if (response.ok) {
      const est = await response.json();
      const pick = (target: string, fallback: number) =>
        est?.[target] != null ? Math.max(1, Math.ceil(Number(est[target]))) : fallback;
      return {
        fastestFee: pick('1', FALLBACK_FEE_TIERS.fastestFee),
        halfHourFee: pick('3', FALLBACK_FEE_TIERS.halfHourFee),
        hourFee: pick('6', FALLBACK_FEE_TIERS.hourFee),
        economyFee: pick('144', FALLBACK_FEE_TIERS.economyFee),
        minimumFee: pick('1008', FALLBACK_FEE_TIERS.minimumFee),
      };
    }
  } catch (error) {
    console.warn('bitcoinRecommendedFee: blockstream fallback failed, using static tiers:', error);
  }

  // Fallback 2: static tiers so the selector never disappears.
  return { ...FALLBACK_FEE_TIERS };
};

export const bitcoinSendFee = async (amount: number, address: string, feeRate: number) => {
  try {
    const response = await fetch(`${BASE_URL}/bitcoin/fee`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ amount, address, feeRate}),
    }));
    // CoinOS answers a refused estimate as a non-2xx status with a plain-text
    // reason. Returning that text as if it were the quote left the screen to
    // toast it, cut off. Read the status first: a refusal throws with the
    // reason attached, and only a JSON quote comes back.
    return await readCoinosJsonText(response);
  } catch (error) {
    console.error('Error estimating bitcoin fee:', error);
    throw error;
  }
};

export const sendBitcoinPayment = async (
  amount: number,
  address: string,
  feeRate: number,
  memo: string,
  idempotencyKey?: string,
) => {
  try {
    const response = await fetch(`${BASE_URL}/bitcoin/send`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Best-effort only. We have NOT confirmed CoinOS honours this, so
        // nothing depends on it: the real duplicate protection is the
        // history check and the indeterminate marker in
        // services/coinos/withdrawGuard. Sending it costs nothing and helps
        // if support exists or arrives later.
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: feeRate === 0 ? JSON.stringify({ amount, address }) : JSON.stringify({ amount, address, feeRate, memo }),
    }));
    // A refusal is a non-2xx status with a plain-text reason (one is a hold on
    // funds that arrived over Lightning). It used to come back as the return
    // value and reach the user as a truncated toast. Now only a JSON success
    // body is returned; anything else throws CoinosRequestError with the
    // status and the reason, and the screen shows the reason in full.
    return await readCoinosJsonText(response);
  } catch (error) {
    console.error('Error sending bitcoin payment:', error);
    // CoinOS answered with a refusal of its own: a clean failure, nothing left
    // the account, and the screen gets the reason as is. Decided before the
    // network-shaped test because a refusal whose text happens to contain
    // "timeout" is not a lost reply. A gateway status or an unreadable success
    // body is NOT a clean failure and falls through to the marker below.
    if (error instanceof CoinosRequestError && !refusalLeavesOutcomeUnknown(error)) {
      throw error;
    }
    // A network-shaped throw means the request's fate is UNKNOWN: CoinOS may
    // well have accepted it and the reply was lost. Reporting that as a
    // failure is what made the withdraw screen say "Please try again" and
    // re-arm the button, which sends the money a second time. Flag it so
    // callers can branch on a marker instead of guessing from the text.
    if (error instanceof CoinosRequestError || isNetworkShapedFailure(error)) {
      throw markWithdrawIndeterminate(
        loc.cypherbox.services.coinos_api.withdrawal_may_have_been_sent,
      );
    }
    throw error;
  }
};

export const getMe = async () => {
  try {
    const response = await fetch(`${BASE_URL}/me`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));
if (__DEV__) console.log('response: ', response?.status)
    if(response?.status === 401){
      expireCoinosSession();
      return null;
    }
    const result = await response.json()
if (__DEV__) console.log('result: ', result)
    return result;
  } catch (error) {
    console.error('Error getting me:', error);
    throw error;
  }
};

/**
 * Currency rates — historically pulled from CoinOS's `/rates` endpoint,
 * but that source proved unreliable: intermittent 5xx, stale figures
 * during quoting flows, and outright broken responses that surfaced
 * as zero-rate displays in the send keyboard, transaction history,
 * invoice-creation USD preview, and the swap screen.
 *
 * Per Bam (May 2026): rates now come from BlueWallet's built-in
 * currency daemon (`blue_modules/currency`), the same machinery
 * the vault screens, Ark card, and HomeScreen's `matchedRate` use.
 * Going through `updateExchangeRate()` means we get:
 *   - The user's selected fiat source (CoinDesk / Coinbase /
 *     CoinGecko / Bitstamp / etc., per `FiatUnit[ticker].source`)
 *   - The 30-minute TTL the daemon enforces — repeated calls don't
 *     spam any single rate provider
 *   - Persistence to AsyncStorage so the cache survives app restarts
 *     and works offline after the first successful fetch
 *
 * Flow:
 *   1. `updateExchangeRate()` — refreshes the cache if stale, no-op
 *      otherwise. This is BlueWallet's own entrypoint; we never call
 *      a rate extractor directly. Errors here are non-fatal; the
 *      daemon stamps `LAST_UPDATED_ERROR: true` and we still try to
 *      read whatever cached value is left.
 *   2. Read the cache from AsyncStorage and return the BTC_USD entry.
 *
 * Return shape preserved as `{ USD: <USD-per-BTC> }` so existing call
 * sites that do `matchKeyAndValue(response, 'USD')` keep working
 * without per-site changes. Auth no longer required (BlueWallet rate
 * is local) — that's a deliberate side benefit: the rate is now
 * available even when the CoinOS token has expired.
 *
 * EUR / GBP etc. are NOT included in the returned object because
 * every current call site only matches 'USD'; if a screen ever needs
 * a different fiat, add it via the same daemon path.
 */
export const getCurrencyRates = async () => {
  try {
    // 1) Refresh BlueWallet's daemon cache (no-op if it's been
    //    called within 10s OR the cache is < 30 min old).
    await updateExchangeRate();

    // 2) Cache hit path — only works when the user's preferred
    //    currency is USD. The daemon stores ONE entry, keyed by
    //    `BTC_<preferredCurrency>`. For USD users this is BTC_USD
    //    and we get a fast read. For users on EUR / GBP / etc.,
    //    BTC_USD never lands in the cache so we fall through.
    const raw = await AsyncStorage.getItem(EXCHANGE_RATES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const cached = parsed?.['BTC_USD'];
      if (typeof cached === 'number' && cached > 0) {
        return { USD: cached };
      }
    }

    // 3) Fallback: call getFiatRate('USD') — BlueWallet's own
    //    rate-source dispatcher in models/fiatUnit.ts. It picks
    //    the extractor configured for the USD FiatUnit (CoinDesk
    //    by default, configurable via fiatUnits.json) and returns
    //    USD-per-BTC. Same machinery the daemon uses internally;
    //    we just skip the daemon's preferred-currency-only cache
    //    layer because non-USD users would otherwise see $0.00
    //    on every CoinOS-paid screen (send keyboard, tx history,
    //    invoice creation, swap).
    const live = await getFiatRate('USD');
    return { USD: Number(live) || 0 };
  } catch (error) {
    console.error('Error getting BlueWallet rate:', error);
    return { USD: 0 };
  }
};

export const getTransactionHistory = async (offset: number, limit: number) => {
  try {
    const response = await fetch(`${BASE_URL}/payments?offset=${offset}&limit=${limit}`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));
    return await response.json();
  } catch (error) {
    console.error('Error fetching getTransactionHistory:', error);
    throw error;
  }
};

export const getTransactionDetail = async (id: number) => {
  try {
    const response = await fetch(`${BASE_URL}/payments/${id}`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));
    return await response.json();
  } catch (error) {
    console.error('Error fetching getTransactionDetail:', error);
    throw error;
  }
};

// ===========================================
// Two-Factor Authentication (2FA/TOTP)
// ===========================================

/**
 * Get OTP secret for 2FA setup.
 * Requires user to have a PIN set (server uses requirePin middleware).
 * Returns: { secret: string, username: string }
 */
export const getOTPsecret = async () => {
  try {
    const response = await fetch(`${BASE_URL}/user/otpsecret`, await withAuthToken({
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }));

    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 401 && errorText.includes('pin')) {
        throw new Error(loc.cypherbox.services.coinos_api.pin_required);
      }
      throw new Error(String(loc.formatString(loc.cypherbox.services.coinos_api.otp_secret_failed, { status: response.status })));
    }

    return await response.json();
  } catch (error) {
    console.error('Error getting OTP secret:', error);
    throw error;
  }
};

/**
 * Enable 2FA on the user's account.
 * @param token - 6-digit TOTP code from authenticator app
 */
export const enableTwoFA = async (token: string) => {
  try {
    const response = await fetch(`${BASE_URL}/user/2fa/enable`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    }));

    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 401) {
        throw new Error(loc.cypherbox.services.coinos_api.invalid_totp);
      }
      throw new Error(String(loc.formatString(loc.cypherbox.services.coinos_api.enable_2fa_failed, { error: errorText })));
    }

if (__DEV__) console.log('[CoinOS] 2FA enabled successfully');
    return { success: true };
  } catch (error) {
    console.error('Error enabling 2FA:', error);
    throw error;
  }
};

/**
 * Disable 2FA on the user's account.
 * @param token - 6-digit TOTP code from authenticator app
 */
export const disableTwoFA = async (token: string) => {
  try {
    const response = await fetch(`${BASE_URL}/user/2fa/disable`, await withAuthToken({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    }));

    if (!response.ok) {
      const errorText = await response.text();
      if (response.status === 401) {
        throw new Error(loc.cypherbox.services.coinos_api.invalid_totp);
      }
      throw new Error(String(loc.formatString(loc.cypherbox.services.coinos_api.disable_2fa_failed, { error: errorText })));
    }

if (__DEV__) console.log('[CoinOS] 2FA disabled successfully');
    return { success: true };
  } catch (error) {
    console.error('Error disabling 2FA:', error);
    throw error;
  }
};

/**
 * Submit 2FA token during login (after password auth).
 * Re-sends login credentials with the TOTP token.
 */
export const verifyTwoFALogin = async (token: string, username: string, password: string, captchaToken?: string) => {
  try {
    // Re-login with credentials + 2FA TOTP code
    // Only include recaptcha if we have it (may have expired since first attempt)
    const payload: any = {
      username,
      password,
      token: token,  // 6-digit TOTP code
    };
    if (captchaToken) {
      payload.recaptcha = captchaToken;
    }
if (__DEV__) console.log('[2FA] Sending login with token:', { username, tokenLength: token.length, hasCaptcha: !!captchaToken });
    
    const response = await fetch(`${BASE_URL}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'CoinOS-Mobile-App',
      },
      body: JSON.stringify(payload),
    });

    const responseText = await response.text();
if (__DEV__) console.log('[2FA] Response status:', response.status, 'body:', responseText);
    
    if (!response.ok) {
      if (response.status === 401) {
        if (responseText.includes('captcha')) {
          throw new Error(loc.cypherbox.services.coinos_api.captcha_failed);
        }
        if (responseText.includes('2fa')) {
          throw new Error(loc.cypherbox.services.coinos_api.invalid_2fa);
        }
        throw new Error(responseText || loc.cypherbox.services.coinos_api.invalid_2fa);
      }
      throw new Error(String(loc.formatString(loc.cypherbox.services.coinos_api.verify_2fa_failed, { error: responseText })));
    }

    // Returns updated user object with full session
    return JSON.parse(responseText);
  } catch (error) {
    console.error('[2FA] Error verifying 2FA login:', error);
    throw error;
  }
};