import React, { useEffect, useRef } from "react";
import { Alert, Platform, TouchableOpacity, View, Image, ActivityIndicator } from "react-native";
import { generateMnemonic as barkGenerateMnemonic } from "@secondts/bark-react-native";
import { generateCheckedArkMnemonic } from "../../../class/seedHealth";
import safetyErrorText from "../../helpers/safetyErrorText";
import styles from "./styles";
import { Button, ScreenLayout, Text } from "@Cypher/component-library";
import { dispatchNavigate, openInAppBrowser } from "@Cypher/helpers";
import { isCoinosAllowed, isStrikeAllowed } from "@Cypher/services/featureFlags";
import { isStrikeInBuild } from "@Cypher/services/buildFlavor";
import useRegionGate from "@Cypher/custom-hooks/useRegionGate";
import { FEATURE_ARK_ENABLED } from "@Cypher/services/ark";
import useAuthStore from "@Cypher/stores/authStore";
import { colors } from "@Cypher/style-guide";
import { authorize } from "react-native-app-auth";
import { jwtDecode } from "jwt-decode";
import { Buffer } from "buffer";
import { dispatchReset } from "@Cypher/helpers/navigation";
import { openSeedSignerGate } from "../SigningHome/seedSigner";
import {
  LoginOption,
  RegisterPrompt,
  HeaderWithLine,
  CreateButton,
  StrikeSignupSheet,
  type StrikeSignupSheetRef,
} from "@Cypher/components";
import accountStyles from "@Cypher/components/CheckingAccount/styles";
import LinearGradient from "react-native-linear-gradient";
import SimpleToast from "react-native-simple-toast";
import Ionicons from "react-native-vector-icons/Ionicons";
import loc from "../../../loc";

const config = {
    id: 'strike',
    name: 'Strike',
    type: 'oauth',
    clientId: "cypherbox",
    // clientSecret removed — do not hardcode secrets
    clientSecret: "",
    redirectUrl: "cypherbox://oauth/callback", // Must match the redirect URI in your Strike app settings
    // No offline_access: it asks Strike to mint a refresh token, and nothing
    // consumes one. The backend relay strips it from the exchange response,
    // and there is no refreshToken reference anywhere in the app. Requesting
    // it only creates a long-lived credential with no consumer.
    scopes: ['partner.currency-exchange-quote.create', 'partner.currency-exchange-quote.execute', 'partner.currency-exchange-quote.read', 'partner.receive-request.read', 'partner.deposit.manage', 'partner.payout-originator.read', 'partner.payment-quote.onchain.create', 'partner.payment-quote.lightning.create', 'partner.payment-quote.execute', 'partner.receive-request.create', "partner.balances.read", "partner.currency-exchange-quote.read", "partner.account.profile.read", "profile", "openid", "partner.invoice.read", "partner.invoice.create", "partner.invoice.quote.generate", "partner.invoice.quote.read", "partner.rates.ticker"], // Specify necessary scopes
    usePKCE: true,
    skipCodeExchange: true,
    idToken: false,
    checks: ['pkce', 'state'],
    // Hardcoded endpoints skip the OIDC discovery fetch
    // (`/.well-known/openid-configuration`) that `issuer` would otherwise
    // trigger before iOS can show the auth permission prompt — that round-
    // trip was ~300-800ms of dead air between tapping "Login" and seeing
    // anything happen. Endpoints verified against the live discovery doc
    // (2026-04-27): Strike uses `/connect/*` paths, NOT `/oauth/*` (the
    // earlier commented-out guesses had the wrong path). If Strike rotates
    // these, re-derive from `https://auth.strike.me/.well-known/openid-configuration`.
    serviceConfiguration: {
      authorizationEndpoint: "https://auth.strike.me/connect/authorize",
      tokenEndpoint: "https://auth.strike.me/connect/token",
      revocationEndpoint: "https://auth.strike.me/connect/revocation",
    },
};

// A Strike sign-in sheet closed this soon after opening is a plain cancel,
// not a page that failed to load, so it gets no hint.
const STRIKE_SIGNIN_QUICK_CANCEL_MS = 3000;

export default function CheckingAccountLogin() {
  const {
    isAuth,
    isStrikeAuth,
    isArkAuth,
    allBTCWallets,
    FirstTimeLightning,
    setStrikeMe,
    setStrikeAuth,
    setStrikeToken,
    setAllBTCWallets,
    setFirstTimeLightning
  } = useAuthStore();
  const [strikeLoading, setStrikeLoading] = React.useState(false);
  const [CoinosException, setCoinosException] = React.useState(false);
  const [StrikeException, setStrikeException] = React.useState(false);
  const [pageLoading, setPageLoading] = React.useState(true);
  const strikeSignupSheetRef = useRef<StrikeSignupSheetRef>(null);
  // The storefront can be unavailable at mount; re-run the region check when
  // it resolves so Strike and CoinOS stop being hidden on a false read.
  const regionGateVersion = useRegionGate();

  useEffect(() => {
    // CoinOS is hidden in the EEA and the UK. Strike is shown only in the
    // countries Strike supports, and never in the EEA or the UK. See
    // services/featureFlags.
    //
    // This replaces an ipapi.co round-trip that used to run here. The
    // gates read what the phone already knows instead (the App Store
    // country and region on iOS; the SIM, mobile network and language
    // country on Android), so they cannot fail offline, a proxy cannot
    // fool them, and no app launch leaks to a third-party IP service.
    setCoinosException(!isCoinosAllowed());
    setStrikeException(!isStrikeAllowed());
    setPageLoading(false);
    // regionGateVersion bumps once the storefront resolves after launch, so
    // the exception flags are recomputed instead of staying fail-closed.
  }, [regionGateVersion]);

  const createCheckingAccountClickHandler = () => {
    openInAppBrowser("https://coinos.io/register");
  };

  const createStrikeAccountClickHandler = () => {
    if (!isStrikeAllowed()) return;
    strikeSignupSheetRef.current?.open();
  };

  const handleCoinosLogin = () => {
    dispatchNavigate("LoginCoinOSScreen");
  };

  const handleArkCreate = () => {
    // Skip the CreateArkScreen intro (experimental warning + hot-vault
    // seed-source toggle) and go straight to the seed-phrase reveal.
    // Mirrors the fresh-seed branch of the old CreateArkScreen.handleCreate.
    let mnemonic: string;
    try {
      mnemonic = generateCheckedArkMnemonic(barkGenerateMnemonic);
    } catch (e: any) {
      Alert.alert(loc.cypherbox.safety_checks.create_failed_title, safetyErrorText(e, loc.cypherbox.safety_checks.seed_unsafe));
      return;
    }
    dispatchNavigate("ArkSeedPhraseScreen", { mnemonic });
  };

  // Manual seed-entry recovery — surfaced as a sibling to the big "Create Ark"
  // CTA so users with a written-down seed never have to dig into Settings or
  // the DEV Capsules tab to find their way back into a wallet on a fresh
  // install. Mirrors the hot-vault "Already have a hot vault? Recover" flow.
  const handleArkRecover = () => {
    dispatchNavigate("RecoverArkScreen");
  };

  const openArkInfo = () => {
    // Bark Vault "Learn more" opens the in-app guide (the same screen as the
    // Capsules tab's "?"), not a web page: it carries the app-specific safety
    // guidance from cypherbox.io/how-to-use-your-bark-vault (offline-phone
    // warning, refresh habit, dust, exit funding) and works offline.
    dispatchNavigate("ArkCapsulesInfoScreen", {});
  };

  // Opens the standalone custodial-risk explainer (CheckingAccountIntro,
  // repurposed from its old role as a one-time gate on the way into this
  // screen — see HomeScreen.loginClickHandler). Reached via the "?" icon
  // next to the CUSTODIAL section header below.
  const openCustodialInfo = () => {
    dispatchNavigate("CheckingAccountIntro");
  };

  const handleStrikeLogin = async () => {
    // The row is hidden where Strike is not offered; this guards any
    // other route into the same handler.
    if (!isStrikeAllowed()) return;
    // Strike's sign-in page runs a Cloudflare check at the email step. It
    // cannot finish inside the sign-in sheet while iOS Lockdown Mode is on
    // (Safari's per-site exclusions do not reach the sheet), and on a slow
    // phone pressing Next before the check completes gets Strike's generic
    // "An error occurred" toast. Either way the user closes the sheet and
    // AppAuth rejects with the same `authentication_failed` code a change
    // of mind produces, so the hint is worded for both. A sheet closed
    // within a few seconds of opening is a plain cancel and gets nothing.
    const openedAt = Date.now();
    let authorized = false;
    try {
      const result = await authorize(config);
      authorized = true;
      const reStrikeTokenExchange = await strikeTokenExchange(result.authorizationCode, result.codeVerifier || '');
      setStrikeToken(reStrikeTokenExchange.access_token);
      setStrikeAuth(true);
      const temp = (allBTCWallets as string[]).filter(w => w !== "STRIKE");
      const tokenParts = reStrikeTokenExchange.access_token.split(".");
      const header = Buffer.from(tokenParts[0], "base64").toString("utf8");
      const payload = Buffer.from(tokenParts[1], "base64").toString("utf8");
      const signature = tokenParts[2];
      const decoded = JSON.parse(payload);
      setStrikeMe(decoded);
      setAllBTCWallets([...temp, "STRIKE"]);
      if(FirstTimeLightning){
        setFirstTimeLightning(false);
        dispatchNavigate("CheckingAccountCreated", { accountType: 'strike' });
      }else{
        dispatchReset("HomeScreen", {
          isComplete: true
        });
      }
      

      // if (balances && balances?.balances) {
      //   const numericAmount = Number(balances.balances[0].amount.replace(/[^0-9\.]/g, ''));
      //   setMatchedRate(numericAmount);
      // }
    } catch (error) {
      console.error("OAuth error", error);
      if (!authorized && Date.now() - openedAt >= STRIKE_SIGNIN_QUICK_CANCEL_MS) {
        Alert.alert(
          loc.cypherbox.account.checking_login.strike_signin_hint_title,
          Platform.OS === 'ios'
            ? loc.cypherbox.account.checking_login.strike_signin_hint_ios
            : loc.cypherbox.account.checking_login.strike_signin_hint_android,
        );
      }
    }
  };

  const strikeTokenExchange = async (code: string, verifier: string) => {
    try {
      setStrikeLoading(true);
      const details = {
        code: code,
        verifier: verifier,
      };      
      const response = await fetch('https://cypherbox-backend.onrender.com/oauth/start', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(details),
      });

      const responseJSON = await response.json();
      if (responseJSON.success) {
        return responseJSON.data;
      } else {
        SimpleToast.show(loc.cypherbox.account.checking_login.strike_auth_failed, SimpleToast.SHORT);
        return null;
      }
    } catch (error) {
      console.error("Fetch Error:", error);
    } finally {
      setStrikeLoading(false);
    }
  };

  
  if(pageLoading){
    return (
      <ScreenLayout showToolbar>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.white} />
        </View>
      </ScreenLayout>
    );
  }

  if(strikeLoading){
    return (
      <ScreenLayout showToolbar>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.white} />
          <Text style={styles.loadingText}>{loc.cypherbox.account.checking_login.logging_in_strike}</Text>
        </View>
      </ScreenLayout>
    );
  }

  // Visibility flags for the two category sections, used to suppress
  // empty headers when every provider in a section is already connected.
  // A provider that is not offered in this region shows a notice in place
  // of its row, so the section still explains itself.
  const showStrikeRow = !isStrikeAuth && !StrikeException;
  const showCoinosRow = !isAuth && !CoinosException;
  // The notice is for a region where Strike is not offered. A build made
  // without the Strike rail (services/buildFlavor) has none anywhere, so it
  // says nothing about it.
  const showStrikeNotice = !isStrikeAuth && StrikeException && isStrikeInBuild();
  const showCoinosNotice = !isAuth && CoinosException;
  const showCustodial = showStrikeRow || showCoinosRow || showStrikeNotice || showCoinosNotice;
  const showArk = FEATURE_ARK_ENABLED && !isArkAuth;

  return (
      <ScreenLayout showToolbar>
      <View style={styles.container}>
        <HeaderWithLine title={loc.cypherbox.account.checking_login.title} titleColor="#FFFFFF" />
        <View style={styles.content}>
          <Text style={styles.intro}>
            {loc.cypherbox.account.checking_login.intro}
          </Text>

          {showArk && (
            <>
              <View style={styles.sectionHeader}>
                <Text bold style={[styles.sectionTitle, styles.sectionTitleAccent]}>
                  {loc.cypherbox.account.checking_login.non_custodial_header}
                </Text>
                <View style={[styles.sectionDivider, styles.sectionDividerArk]} />
              </View>
              <Text style={styles.sectionSubtitle}>
                {loc.cypherbox.account.checking_login.non_custodial_subtitle}
              </Text>

              {/* Ark (Second.tech) — gated behind FEATURE_ARK_ENABLED until
                  mainnet ASP launches. Re-enable in services/ark/config.ts.
                  Row layout mirrors Strike/CoinOS: [Ark Vault 🚣 + Second]
                  on the left, [Recover] on the right (yellow-accented to
                  signal the non-custodial provider). The boat-outline
                  glyph reuses the same Ark visual identifier the Vault
                  tab and home Card use, so the brand is consistent. */}
              <View style={accountStyles.providerRow}>
                <LoginOption
                  label={loc.cypherbox.account.checking_login.create_bark_vault}
                  labelColor={colors.white}
                  iconPrefixIonicon="boat-outline"
                  iconPrefixTint={colors.white}
                  borderColor={colors.ark.extralight}
                  onPress={handleArkCreate}
                  containerStyle={accountStyles.loginOptionContainerInRow}
                />
                <CreateButton
                  label={loc.cypherbox.account.checking_login.recover}
                  accentColor={colors.ark.light}
                  onPress={handleArkRecover}
                />
              </View>
              {/* Ark experimental disclaimer — replaces the prior
                  RegisterPrompt with a tighter, more professional
                  inline note. Yellow "Learn more" matches the wallet's
                  accent so the affordance reads as Ark-specific. */}
              <View style={accountStyles.experimentalNotice}>
                <Ionicons
                  name="warning-outline"
                  size={13}
                  color={colors.ark.light}
                  style={accountStyles.experimentalIcon}
                />
                <Text style={accountStyles.experimentalText}>
                  {loc.cypherbox.account.checking_login.experimental_warning}{' '}
                </Text>
                <TouchableOpacity onPress={openArkInfo} activeOpacity={0.7}>
                  <Text bold style={accountStyles.experimentalLink}>{loc.cypherbox.account.checking_login.learn_more}</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {showCustodial && (
            <>
              <View style={styles.sectionHeader}>
                <Text bold style={styles.sectionTitle}>{loc.cypherbox.account.checking_login.custodial_header}</Text>
                {/* On-demand explainer of custodial-Lightning trust
                    assumptions. Replaces the prior one-time
                    CheckingAccountIntro gate so users who already
                    understand the model aren't forced through it on
                    every install. */}
                <TouchableOpacity
                  onPress={openCustodialInfo}
                  activeOpacity={0.7}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={styles.helpIcon}
                  accessibilityLabel={loc.cypherbox.account.checking_login.custodial_info_a11y}
                  accessibilityRole="button"
                >
                  <Ionicons name="help-circle-outline" size={16} color={colors.white} />
                </TouchableOpacity>
                <View style={styles.sectionDivider} />
              </View>
              {(showStrikeRow || showCoinosRow) && (
                <Text style={styles.sectionSubtitle}>
                  {loc.cypherbox.account.checking_login.custodial_subtitle}
                </Text>
              )}

              {showStrikeRow && (
                /* Side-by-side row: [Login to + Strike logo] + [Create].
                   The wider login pill stays on the LEFT; the narrower
                   pink-bordered Create button takes the remaining space
                   and links to Strike's signup page. */
                <View style={accountStyles.providerRow}>
                  <LoginOption
                    label={loc.cypherbox.account.checking_login.login_to}
                    logo={require("@Cypher/assets/images/strike.png")}
                    onPress={handleStrikeLogin}
                    containerStyle={accountStyles.loginOptionContainerInRow}
                  />
                  <CreateButton onPress={createStrikeAccountClickHandler} />
                </View>
              )}
              {showStrikeNotice && (
                <Text style={styles.regionNotice}>
                  {loc.cypherbox.account.checking_login.strike_region_notice}
                </Text>
              )}
              {showCoinosRow && (
                <View style={accountStyles.providerRow}>
                  <LoginOption
                    label={loc.cypherbox.account.checking_login.login_to}
                    logo={require("@Cypher/assets/images/coinos.png")}
                    onPress={handleCoinosLogin}
                    containerStyle={accountStyles.loginOptionContainerInRow}
                  />
                  <CreateButton onPress={createCheckingAccountClickHandler} />
                </View>
              )}
              {showCoinosNotice && (
                /* Shown instead of the CoinOS tile in the EEA and the UK.
                   Rendering a reason beats hiding the row silently: the
                   previous gate just dropped it, which reads as a bug and
                   generates support mail. */
                <Text style={styles.regionNotice}>
                  {loc.cypherbox.account.checking_login.coinos_region_notice}
                </Text>
              )}
            </>
          )}

          {/* Not a Lightning wallet: an offline phone used as a cold signer. Last and in green, so it stands apart. */}
          <View style={styles.sectionHeader}>
            <Text bold style={[styles.sectionTitle, styles.sectionTitleSigner]}>
              {loc.cypherbox.account.checking_login.cold_signing_header}
            </Text>
            <View style={[styles.sectionDivider, styles.sectionDividerSigner]} />
          </View>
          <Text style={styles.sectionSubtitle}>
            {Platform.OS === "ios"
              ? loc.cypherbox.account.checking_login.cold_signing_subtitle_ios
              : loc.cypherbox.account.checking_login.cold_signing_subtitle}
          </Text>
          <LoginOption
            label={loc.cypherbox.seed_signer.title}
            labelColor={colors.green}
            iconPrefixIonicon="qr-code-outline"
            iconPrefixTint={colors.green}
            borderColor={colors.green}
            onPress={openSeedSignerGate}
          />
        </View>
      </View>
      <StrikeSignupSheet ref={strikeSignupSheetRef} />
    </ScreenLayout>
  );
}
